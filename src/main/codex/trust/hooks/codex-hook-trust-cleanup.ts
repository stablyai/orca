import { editCodexHookTrust } from '../toml/config-toml-hook-trust-async'
import { removeHookTrustContent } from '../toml/config-toml-hook-trust-edit'
import { readHookTrustContent } from '../toml/config-toml-hook-trust-read'
import { win32 as pathWin32 } from 'node:path'
import {
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookDefinition
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import {
  readHookTrustEntries,
  removeHookTrustEntries,
  type CodexTrustEntry
} from '../toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  computeCodexTrustKey as computeTrustKey,
  computeCodexTrustedHash as computeTrustedHash,
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup,
  parseCodexTrustKey as parseTrustKey
} from '../identity/codex-trust-identity'
import { createCodexHookTrustEntry } from '../../hooks/definitions/codex-hook-identity'
import {
  CODEX_MANAGED_EVENT_LABELS,
  getCodexConfigTomlPath,
  getManagedScriptPath,
  getSystemCodexConfigTomlPath,
  wrapReadablePosixHookCommand
} from '../../hooks/definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../../hooks/definitions/codex-hook-command-form'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  removeCodexManagedHookTrustEntries,
  removeStaleWslCodexManagedHookTrustEntries
} from '../grants/codex-managed-trust-reconciliation'
import type { CodexTrustGrantLedgerHome } from '../grants/codex-trust-grant-ledger'
import type { CodexHookHashes } from './codex-hook-trust-derivation'
import type { CodexWslRuntimeHookInstallPlan } from '../../hooks/installation/codex-wsl-hook-install-plan'

export function collectManagedTrustEntries(
  sourcePath: string,
  eventName: string,
  definitions: readonly HookDefinition[],
  isManagedCommand: (command: string | undefined) => boolean
): CodexTrustEntry[] {
  const entries: CodexTrustEntry[] = []
  definitions.forEach((definition, groupIndex) => {
    const hooks = Array.isArray(definition.hooks) ? definition.hooks : []
    hooks.forEach((hook, handlerIndex) => {
      if (!isManagedCommand(hook.command)) {
        return
      }
      const entry = createCodexHookTrustEntry(
        sourcePath,
        eventName,
        groupIndex,
        handlerIndex,
        definition,
        hook
      )
      if (entry) {
        entries.push(entry)
      }
    })
  })
  return entries
}

export async function removeSelfComputedMatchingTrustEntries(
  configPath: string,
  entries: readonly CodexTrustEntry[]
): Promise<void> {
  if (entries.length === 0) {
    return
  }
  await editCodexHookTrust(configPath, 'skip', (content) => {
    const existing = readHookTrustContent(content)
    const ownedKeys = entries.flatMap((entry) => {
      const key = computeTrustKey(entry)
      return existing.get(key)?.trustedHash === computeTrustedHash(entry) ? [key] : []
    })
    return removeHookTrustContent(content, ownedKeys)
  })
}

export function removeStaleRuntimeHookTrustEntries(
  tomlPath: string,
  runtimeHooksPath: string,
  expectedEntries: readonly CodexTrustEntry[]
): void {
  const expectedHashes = new Map(
    expectedEntries.map((entry) => [
      normalizeHookTrustKeyForLookup(computeTrustKey(entry)),
      entry.trustedHash ?? computeTrustedHash(entry)
    ])
  )
  const canonicalRuntimeHooksPath = getCodexExplicitHomeHookSourcePath(runtimeHooksPath)
  const staleKeys: string[] = []
  for (const [key, state] of readHookTrustEntries(tomlPath)) {
    const parsed = parseTrustKey(key)
    if (!parsed || !codexHookSourcePathsEqual(parsed.sourcePath, canonicalRuntimeHooksPath)) {
      continue
    }
    const expectedHash = expectedHashes.get(normalizeHookTrustKeyForLookup(key))
    // Undefined hashes from conflicting tables must not match unexpected keys and survive cleanup.
    if (expectedHash !== undefined && expectedHash === state.trustedHash) {
      continue
    }
    staleKeys.push(key)
  }
  if (staleKeys.length > 0) {
    removeHookTrustEntries(tomlPath, staleKeys)
  }
}

export async function removeSystemManagedHookTrustEntries(
  systemHomePath: string,
  sourcePaths: readonly [string, ...string[]],
  codexHashes: readonly CodexHookHashes[],
  tomlPath: string = getSystemCodexConfigTomlPath()
): Promise<void> {
  await removeCodexManagedHookTrustEntries({
    codexHashes,
    tomlPath,
    runtimeHomePath: systemHomePath,
    sourcePaths,
    command: getManagedCommand(getManagedScriptPath()),
    managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
    timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS
  })
}

export async function removeRuntimeManagedHookTrustEntries(
  configPath: string,
  codexHashes: readonly CodexHookHashes[],
  runtimeHomePath: string = resolveOrcaManagedCodexHomePath()
): Promise<void> {
  try {
    await removeCodexManagedHookTrustEntries({
      codexHashes,
      // A per-account home keeps its own trust and ledger; never touch the default home's.
      tomlPath: getCodexConfigTomlPath(runtimeHomePath),
      runtimeHomePath,
      sourcePaths: [configPath],
      command: getManagedCommand(getManagedScriptPath()),
      managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
      timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS,
      sourceUsesExplicitCodexHome: true
    })
  } catch (error) {
    // Stale trust is inert once hooks.json no longer references the hook.
    console.warn('[codex-hook-service] failed to clean trust entries', error)
  }
}

export async function removeWslRuntimeManagedHookTrustEntries(
  plan: CodexWslRuntimeHookInstallPlan
): Promise<void> {
  try {
    await removeCodexManagedHookTrustEntries({
      tomlPath: plan.tomlPath,
      runtimeHomePath: pathWin32.dirname(plan.tomlPath),
      sourcePaths: [plan.trustConfigPath],
      command: wrapReadablePosixHookCommand(plan.commandScriptPath),
      managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
      timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS
    })
  } catch (error) {
    // Stale trust is inert once hooks.json no longer references the hook.
    console.warn('[codex-hook-service] failed to clean WSL trust entries', error)
  }
}

export async function removeStaleWslRuntimeManagedHookTrustEntries(
  tomlPath: string,
  desiredEntries: readonly CodexTrustEntry[],
  priorLedgerHomes: readonly CodexTrustGrantLedgerHome[] = []
): Promise<void> {
  await removeStaleWslCodexManagedHookTrustEntries({
    tomlPath,
    runtimeHomePath: pathWin32.dirname(tomlPath),
    desiredEntries,
    managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
    timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS,
    buildManagedCommand: (linuxRuntimeHome) =>
      wrapReadablePosixHookCommand(`${linuxRuntimeHome}/.orca/agent-hooks/codex-hook.sh`),
    priorLedgerHomes
  })
}
