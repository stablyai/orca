import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveEntryPath } from '../../../filesystem/resolve-entry-path'
import {
  hookRemovalApproval,
  withRollingBackup
} from '../../../agent-hooks/installation/hook-removal-paths'
import {
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-write'
import { readHooksJsonWithRaw } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import { findManagedTomlBlocks } from '../../../agent-hooks/installation/configuration/managed-toml-ownership'
import type { CodexTrustEntry } from '../../trust/toml/config-toml-trust'
import { unlinkSync } from 'node:fs'
import { writeTomlConfigAtomically as writeConfigAtomically } from '../../configuration/toml/config-toml-atomic-write'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import {
  getConfigPath,
  getSystemCodexConfigTomlPath,
  getSystemConfigPath
} from '../definitions/codex-hook-definition'
import { isRetiredCodexHookCommand } from './codex-hook-retired-commands'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  collectManagedTrustEntries,
  removeSelfComputedMatchingTrustEntries
} from '../../trust/hooks/codex-hook-trust-cleanup'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { getRealHomeHookKeySourcePaths } from './codex-real-home-hooks-json'
import { mutateRealHomeHooksPreservingUserTrust } from '../../trust/hooks/codex-user-hook-trust-moves'

const LEGACY_ORCA_PROFILE_NAME = 'orca-agent-status'
const LEGACY_ORCA_PROFILE_BLOCK_START = '# BEGIN ORCA AGENT STATUS HOOKS'
const LEGACY_ORCA_PROFILE_BLOCK_END = '# END ORCA AGENT STATUS HOOKS'

export function getLegacyCodexProfileTomlPath(): string {
  return join(getSystemCodexHomePath(), `${LEGACY_ORCA_PROFILE_NAME}.config.toml`)
}

export function cleanupLegacySystemManagedHooks(): Promise<void> {
  // Serialize with reconciliation: both write real-home hooks and trust.
  return runExclusivelyForCodexTrustConfig(
    getSystemCodexConfigTomlPath(),
    sweepLegacySystemManagedHooks
  )
}

// Current hooks are shared across builds; remove them only on explicit opt-out.
async function sweepLegacySystemManagedHooks(): Promise<void> {
  const legacyConfigPath = getSystemConfigPath()
  const runtimeConfigPath = getConfigPath()
  if (legacyConfigPath === runtimeConfigPath) {
    return
  }

  // Parse and snapshot the same bytes so the pre-write guard detects concurrent saves.
  const { raw: previousRaw, config } = readHooksJsonWithRaw(legacyConfigPath)
  if (!config?.hooks || previousRaw === null) {
    return
  }

  // Symlinked homes may also have approvals keyed by their resolved paths.
  const sourcePaths = getRealHomeHookKeySourcePaths()
  const nextHooks = { ...config.hooks }
  const trustEntries: CodexTrustEntry[] = []
  let removedManagedHook = false
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    for (const sourcePath of sourcePaths) {
      // Avoid push(...entries) argument limits on large user configs.
      for (const entry of collectManagedTrustEntries(
        sourcePath,
        eventName,
        definitions,
        isRetiredCodexHookCommand
      )) {
        trustEntries.push(entry)
      }
    }
    const cleaned = removeManagedCommands(definitions, isRetiredCodexHookCommand)
    removedManagedHook ||= definitions.some((definition) =>
      hookDefinitionHasManagedCommand(definition, isRetiredCodexHookCommand)
    )
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  if (removedManagedHook) {
    // Preserve other hook managers' metadata in the user's system file.
    const hooksWritePath = resolveHooksJsonWritePath(legacyConfigPath)
    mutateRealHomeHooksPreservingUserTrust({
      sourcePaths,
      tomlPath: getSystemCodexConfigTomlPath(),
      beforeHooks: config.hooks,
      afterHooks: nextHooks,
      writeHooks: () => {
        if (
          readFileSync(legacyConfigPath, 'utf-8') !== previousRaw ||
          resolveHooksJsonWritePath(legacyConfigPath) !== hooksWritePath
        ) {
          // Refuse to overwrite a concurrent save with this stale parse.
          throw new Error('System Codex hooks changed since Orca read them')
        }
        writeHooksJson(hooksWritePath, { ...config, hooks: nextHooks }, { preserveMode: true })
      }
    })
    removeSelfComputedMatchingTrustEntries(getSystemCodexConfigTomlPath(), trustEntries)
  }
}

export function stripLegacyManagedProfileBlock(content: string): string {
  const regions = findManagedTomlBlocks(content, {
    startMarker: LEGACY_ORCA_PROFILE_BLOCK_START,
    endMarker: LEGACY_ORCA_PROFILE_BLOCK_END
  })
  // Orphan markers must not hide complete blocks or consume surrounding user text.
  const region = regions.find((candidate) => candidate.terminated) ?? regions[0]
  if (!region) {
    return content
  }
  if (!region.terminated) {
    // #18861: an unknown legacy body without an end marker cannot be safely separated from user text.
    return content
  }
  // Preserve Windows line endings when joining the remaining config.
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const before = content.slice(0, region.markerOffset).replace(/[ \t]*(?:\r?\n)*$/, '')
  const after = content.slice(region.endOffset).replace(/^(?:\r?\n)+/, '')
  if (!before) {
    return after
  }
  if (!after) {
    return before.endsWith('\n') ? before : `${before}${eol}`
  }
  return `${before}${eol}${eol}${after}`
}

async function cleanupLegacyCodexProfileHooks(): Promise<void> {
  const path = getLegacyCodexProfileTomlPath()
  if (!existsSync(path)) {
    return
  }

  const approve = hookRemovalApproval.getStore()
  const profilePath = approve ? await resolveEntryPath(path) : path
  const target = approve ? await realpath(profilePath) : undefined
  if (target) {
    approve?.('codex', [profilePath, ...withRollingBackup(target)])
  }
  const existing = readFileSync(profilePath, 'utf-8')
  const next = stripLegacyManagedProfileBlock(existing)
  if (next === existing) {
    return
  }
  // Both refuse when a save landed after the read; the next cleanup pass retries.
  if (next.trim().length > 0) {
    if (
      !writeConfigAtomically(profilePath, next, existing, {
        backup: true,
        isCurrent: (writePath) => !target || writePath === target
      })
    ) {
      throw new ConcurrentFileEditError(profilePath)
    }
    return
  }
  if (readFileSync(profilePath, 'utf-8') !== existing) {
    throw new ConcurrentFileEditError(profilePath)
  }
  unlinkSync(profilePath)
  observeFilePublication(profilePath, null)
}

export async function cleanupLegacyManagedHookRepresentations(): Promise<boolean> {
  try {
    await cleanupLegacySystemManagedHooks()
    await cleanupLegacyCodexProfileHooks()
    return true
  } catch (error) {
    if (hookRemovalApproval.getStore()) {
      throw error
    }
    console.warn('[codex-hook-service] failed to clean legacy Codex hooks', error)
    return false
  }
}
