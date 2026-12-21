import { serializeClaudeAgentViewConfig } from './agent-view-config-lock'
import {
  ownership,
  markerName,
  planClaudeAgentViewInstall,
  planClaudeAgentViewDisable,
  planOwnedBindingRemoval
} from './agent-view-binding-plan'
import { dirname, join, posix } from 'node:path'
import { existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rm } from 'node:fs/promises'
import type { SFTPWrapper } from 'ssh2'
import { ConcurrentFileEditError } from '../../filesystem/concurrent-file-edit-guard'
import { writeHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-write'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  readHooksJson,
  parseHooksJsonText,
  readHooksJsonWithRaw
} from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  claudeAgentViewChord,
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings,
  serializeClaudeAgentViewBindings
} from './agent-view-keybindings'
import {
  readHooksJsonRemote,
  writeHooksJsonRemote
} from '../../agent-hooks/installation/configuration/hooks-json-remote'
import { readTextFileRemote } from '../../agent-hooks/installation/remote/hook-text-files-remote'
import { renamePlain } from '../../agent-hooks/installation/remote/hook-sftp-operations'
import { CLAUDE_AGENT_VIEW_PLUGIN } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'

// Called only after the user opts in; a surviving marker remembers deletions and edited chords.
export function installClaudeAgentView(configPath: string): boolean {
  const configDir = dirname(configPath)
  const keybindings = join(configDir, 'keybindings.json')
  const { raw, config: rawConfig } = readHooksJsonWithRaw(keybindings)
  const config = raw === null ? rawConfig : parseClaudeAgentViewBindings(raw)
  if (!config) {
    return false
  }
  const marker = join(configDir, markerName)
  const legacyRoot = join(configDir, 'skills', CLAUDE_AGENT_VIEW_PLUGIN)
  const legacy = readHooksJson(join(legacyRoot, '.claude-plugin', 'orca-managed.json'))
  if (legacy?.owner === ownership.owner) {
    writeHooksJson(marker, { ...legacy, setup: 'attempted' })
    rmSync(legacyRoot, { recursive: true, force: true })
    return claudeAgentViewChord(raw ?? '') !== undefined
  }
  const previous = existsSync(marker) ? readHooksJson(marker) : undefined
  const plan = planClaudeAgentViewInstall(raw, config, previous)
  if (plan.marker) {
    writeHooksJson(marker, plan.marker)
    writeHooksJson(keybindings, plan.config, {
      serialized: serializeClaudeAgentViewBindings(raw, plan.config)
    })
  }
  return plan.supported
}

export function removeClaudeAgentView(configPath: string): void {
  const configDir = dirname(configPath)
  const root = join(configDir, 'skills', CLAUDE_AGENT_VIEW_PLUGIN)
  const legacy = readHooksJson(join(root, '.claude-plugin', 'orca-managed.json'))
  const markerPath = join(configDir, markerName)
  const marker = legacy?.owner === ownership.owner ? legacy : readHooksJson(markerPath)
  if (marker?.owner !== ownership.owner) {
    return
  }
  const keybindings = join(configDir, 'keybindings.json')
  const { raw, config: rawConfig } = readHooksJsonWithRaw(keybindings)
  const config = raw === null ? rawConfig : parseClaudeAgentViewBindings(raw)
  const plan = planClaudeAgentViewDisable(config, marker)
  writeHooksJson(markerPath, plan.marker)
  if (raw !== null && plan.config && plan.removals.length > 0) {
    writeHooksJson(keybindings, plan.config, {
      serialized: removeClaudeAgentViewBindings(raw, plan.removals)
    })
  }
  if (legacy?.owner === ownership.owner) {
    rmSync(root, { recursive: true, force: true })
  }
}

function retirementMarker(
  previous: HooksConfig | null,
  legacy: HooksConfig,
  config: HooksConfig | null,
  removed: boolean
): HooksConfig {
  return {
    ...(previous?.owner === ownership.owner ? previous : { ...legacy, setup: 'attempted' }),
    ...(removed ? { setup: 'pending' } : {}),
    cleanupPending: !config
  }
}

export type GuardedSnapshot = { raw: string | null; target: string | null }
const nullOnEnoent = (e: unknown) =>
  e instanceof Error && 'code' in e && e.code === 'ENOENT' ? null : Promise.reject(e)

async function resolveLinkTarget(filePath: string): Promise<string | null> {
  const info = await lstat(filePath).catch(nullOnEnoent)
  return !info ? null : info.isSymbolicLink() ? await realpath(filePath) : filePath
}

export async function readGuardedText(filePath: string): Promise<GuardedSnapshot> {
  const target = await resolveLinkTarget(filePath)
  const raw = target ? await readFile(target, 'utf8').catch(nullOnEnoent) : null
  return raw === null ? { raw: null, target: null } : { raw, target }
}

export async function writeGuardedJson(
  filePath: string,
  snap: GuardedSnapshot,
  config: HooksConfig,
  serialized?: string
): Promise<void> {
  if ((await resolveLinkTarget(filePath)) !== snap.target) {
    throw new ConcurrentFileEditError(filePath)
  }
  await writeHooksJsonAsync(filePath, config, { expectedRaw: snap.raw, serialized })
}

export async function withAgentViewCas<T>(run: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await run()
    } catch (e) {
      if (!(e instanceof ConcurrentFileEditError) || i >= 2) {
        throw e
      }
    }
  }
}

export function refreshClaudeAgentView(configPath: string): Promise<void> {
  return serializeClaudeAgentViewConfig(configPath, () =>
    withAgentViewCas(() => retireLegacyClaudeAgentView(configPath))
  )
}

export async function retireLegacyClaudeAgentView(configPath: string): Promise<void> {
  const configDir = dirname(configPath)
  const root = join(configDir, 'skills', CLAUDE_AGENT_VIEW_PLUGIN)
  const legacy = parseHooksJsonText(
    await readFile(join(root, '.claude-plugin', 'orca-managed.json'), 'utf8').catch(() => '{}')
  )
  const markerPath = join(configDir, markerName)
  const markerSnap = await readGuardedText(markerPath)
  const previous = markerSnap.raw === null ? null : parseHooksJsonText(markerSnap.raw)
  if (markerSnap.raw !== null && previous === null) {
    return
  }
  const marker =
    legacy?.owner === ownership.owner ? legacy : previous?.cleanupPending === true ? previous : null
  if (marker?.owner !== ownership.owner) {
    return
  }
  const keybindings = join(configDir, 'keybindings.json')
  const bindingsSnap = await readGuardedText(keybindings).catch((error: unknown) => {
    console.warn('[agent-hooks] Claude agent view binding cleanup deferred', error)
    return undefined
  })
  const raw = bindingsSnap?.raw
  const config = raw === undefined ? null : parseClaudeAgentViewBindings(raw)
  const planned = config ? planOwnedBindingRemoval(config, marker) : null
  if (planned && bindingsSnap && raw !== undefined && raw !== null && planned.removals.length > 0) {
    await writeGuardedJson(
      keybindings,
      bindingsSnap,
      planned.config,
      removeClaudeAgentViewBindings(raw, planned.removals)
    )
  }
  await writeGuardedJson(
    markerPath,
    markerSnap,
    retirementMarker(previous, marker, config, (planned?.removals.length ?? 0) > 0)
  )
  if (legacy?.owner === ownership.owner) {
    await rm(root, { recursive: true, force: true })
  }
}

export async function removeClaudeAgentViewRemote(
  sftp: SFTPWrapper,
  configPath: string
): Promise<void> {
  const configDir = posix.dirname(configPath)
  const root = posix.join(configDir, 'skills', CLAUDE_AGENT_VIEW_PLUGIN)
  const legacy = await readHooksJsonRemote(
    sftp,
    posix.join(root, '.claude-plugin', 'orca-managed.json')
  )
  const markerPath = posix.join(configDir, markerName)
  const previous = await readHooksJsonRemote(sftp, markerPath)
  const marker =
    legacy?.owner === ownership.owner ? legacy : previous?.cleanupPending === true ? previous : null
  if (marker?.owner !== ownership.owner) {
    return
  }
  const keybindings = posix.join(configDir, 'keybindings.json')
  const raw = await readTextFileRemote(sftp, keybindings).catch((error: unknown) => {
    console.warn('[agent-hooks] Remote Claude agent view binding cleanup deferred', error)
    return undefined
  })
  const config = raw === undefined ? null : parseClaudeAgentViewBindings(raw)
  const planned = config ? planOwnedBindingRemoval(config, marker) : null
  await writeHooksJsonRemote(
    sftp,
    markerPath,
    retirementMarker(previous, marker, config, (planned?.removals.length ?? 0) > 0)
  )
  if (planned && raw !== undefined && raw !== null && planned.removals.length > 0) {
    await writeHooksJsonRemote(sftp, keybindings, planned.config, {
      serialized: removeClaudeAgentViewBindings(raw, planned.removals)
    })
  }
  if (legacy?.owner === ownership.owner) {
    await renamePlain(sftp, root, posix.join(configDir, `orca-agent-view-retired-${randomUUID()}`))
  }
}
