import {
  observeCodexSettingsBaseline,
  type CodexSource
} from '../../configuration/settings/config-settings-baseline'
import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { rmSync, writeFileSync } from 'node:fs'
import { assertGuardedFileCurrent } from '../../../filesystem/concurrent-file-edit-guard'
import { join } from 'node:path'
import { createManagedCommandMatcher } from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  readHookTrustEntries,
  upsertHookTrustEntries,
  type CodexEventLabel,
  type CodexTrustEntry
} from '../toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup,
  parseCodexTrustKey as parseTrustKey
} from '../identity/codex-trust-identity'
import {
  CODEX_EVENT_NAME_BY_LABEL,
  createCodexHookTrustEntry,
  getCodexUserHookMirrorSignature,
  getCodexManagedScriptFileName
} from '../../hooks/definitions/codex-hook-identity'

// Promote runtime approvals before mirroring so users do not have to approve them on every launch.

type HookTrustProvenanceEntry = {
  trustedHash?: string
  enabled?: boolean
}

type HookTrustProvenanceFile = {
  sourceIdentity?: string
  version: 1 | 2
  entries: Record<string, HookTrustProvenanceEntry>
}

type HookTrustProvenance = {
  sourceIdentity?: string
  version: number
  entries: Map<string, HookTrustProvenanceEntry>
}

// Version 1 snapshots could not record these events, so a missing entry there proves nothing.
const EVENTS_UNRECORDED_BY_PROVENANCE_V1: ReadonlySet<CodexEventLabel> = new Set(['session_end'])

export function getProvenancePath(runtimeHomePath: string): string {
  return join(runtimeHomePath, '.orca-hook-trust-provenance.json')
}

/** Missing, unreadable or malformed provenance cannot establish an approval's origin. */
function readHookTrustProvenance(runtimeHomePath: string): HookTrustProvenance | null {
  const provenancePath = getProvenancePath(runtimeHomePath)
  let rawProvenance: string
  try {
    rawProvenance = readFileSync(provenancePath, 'utf-8')
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(rawProvenance)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const entries = (parsed as HookTrustProvenanceFile).entries
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      return null
    }
    const result = new Map<string, HookTrustProvenanceEntry>()
    for (const [key, value] of Object.entries(entries)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        result.set(key, {
          ...(typeof value.trustedHash === 'string' ? { trustedHash: value.trustedHash } : {}),
          ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {})
        })
      }
    }
    const version = (parsed as HookTrustProvenanceFile).version
    return {
      sourceIdentity: (parsed as HookTrustProvenanceFile).sourceIdentity,
      version: typeof version === 'number' ? version : 1,
      entries: result
    }
  } catch {
    return null
  }
}

/** Call before a pass rewrites runtime hooks or trust, so a pass stopped before its snapshot leaves no stale provenance. */
export function invalidateCodexRuntimeHookTrustProvenance(runtimeHomePath: string): void {
  const provenancePath = getProvenancePath(runtimeHomePath)
  // Why: an approval saved since promotion must conflict now, so the retry still has provenance to promote it.
  assertGuardedFileCurrent(join(runtimeHomePath, 'config.toml'))
  assertGuardedFileCurrent(provenancePath)
  rmSync(provenancePath, { force: true })
  observeFilePublication(provenancePath, null)
}

/** Snapshot after all trust writes to distinguish Orca changes from later user approvals. */
export function snapshotCodexRuntimeHookTrustProvenance(
  runtimeHomePath: string = getOrcaManagedCodexHomePath(),
  source?: CodexSource
): boolean {
  try {
    // Why: a snapshot of another writer's edit would later pass for Orca's own output.
    assertGuardedFileCurrent(join(runtimeHomePath, 'config.toml'))
    const runtimeHooksPath = join(runtimeHomePath, 'hooks.json')
    const canonicalRuntimeHooksPath = getCodexExplicitHomeHookSourcePath(runtimeHooksPath)
    const entries: Record<string, HookTrustProvenanceEntry> = {}
    for (const [key, state] of readHookTrustEntries(join(runtimeHomePath, 'config.toml'))) {
      const parsed = parseTrustKey(key)
      if (!parsed || !codexHookSourcePathsEqual(parsed.sourcePath, canonicalRuntimeHooksPath)) {
        continue
      }
      entries[normalizeHookTrustKeyForLookup(key)] = {
        ...(state.trustedHash !== undefined ? { trustedHash: state.trustedHash } : {}),
        ...(state.enabled !== undefined ? { enabled: state.enabled } : {})
      }
    }
    const file: HookTrustProvenanceFile = { version: 2, sourceIdentity: source?.identity, entries }
    const serialized = `${JSON.stringify(file, null, 2)}\n`
    assertGuardedFileCurrent(getProvenancePath(runtimeHomePath))
    writeFileSync(getProvenancePath(runtimeHomePath), serialized, {
      encoding: 'utf-8',
      mode: 0o600
    })
    observeFilePublication(getProvenancePath(runtimeHomePath), serialized)
    return true
  } catch (error) {
    console.warn('[codex-hook-promotion] failed to snapshot hook trust provenance', error)
    return false
  }
}

/** Promote user approvals into canonical config before the mirror replaces runtime trust. */
export function promoteCodexRuntimeHookApprovalsToSystem(
  runtimeHomePath: string = getOrcaManagedCodexHomePath(),
  source?: CodexSource
): boolean {
  try {
    promoteCodexRuntimeHookApprovalsToSystemUnsafe(runtimeHomePath, source)
    return true
  } catch (error) {
    // Promotion failures must not block hook installation or Codex launch.
    console.warn('[codex-hook-promotion] failed to promote runtime hook approvals', error)
    return false
  }
}

function promoteCodexRuntimeHookApprovalsToSystemUnsafe(
  runtimeHomePath: string,
  source?: CodexSource
): void {
  const systemHomePath = source?.path ?? getSystemCodexHomePath()
  const runtimeHooksPath = join(runtimeHomePath, 'hooks.json')
  const systemHooksPath = join(systemHomePath, 'hooks.json')
  const canonicalRuntimeHooksPath = getCodexExplicitHomeHookSourcePath(runtimeHooksPath)
  if (canonicalRuntimeHooksPath === normalizeCodexHookSourcePath(systemHooksPath)) {
    return
  }
  const runtimeTomlPath = join(runtimeHomePath, 'config.toml')
  if (!existsSync(runtimeTomlPath)) {
    return
  }
  // Without provenance, stale mirrored trust could be mistaken for an approval and undo a revocation.
  const provenance = readHookTrustProvenance(runtimeHomePath)
  if (!provenance || provenance.sourceIdentity !== source?.identity) {
    return
  }
  const runtimeTrust = readHookTrustEntries(runtimeTomlPath)
  if (runtimeTrust.size === 0) {
    return
  }
  // Inspect the approved layout before install rewrites runtime hooks.json.
  const runtimeConfig = readHooksJson(runtimeHooksPath)
  const systemConfig = readHooksJson(systemHooksPath)
  if (!runtimeConfig?.hooks || !systemConfig?.hooks) {
    return
  }
  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())

  const promotions: CodexTrustEntry[] = []
  for (const [key, state] of runtimeTrust) {
    if (!state.trustedHash) {
      continue
    }
    const parsed = parseTrustKey(key)
    if (!parsed || !codexHookSourcePathsEqual(parsed.sourcePath, canonicalRuntimeHooksPath)) {
      continue
    }
    const previous = provenance.entries.get(normalizeHookTrustKeyForLookup(key))
    if (
      !previous &&
      provenance.version < 2 &&
      EVENTS_UNRECORDED_BY_PROVENANCE_V1.has(parsed.eventLabel)
    ) {
      // Why: may predate the snapshot, and promoting it could re-enable a hook disabled in ~/.codex.
      continue
    }
    if (
      previous &&
      previous.trustedHash === state.trustedHash &&
      (previous.enabled ?? true) === (state.enabled ?? true)
    ) {
      // Unchanged Orca-written entries are not new user approvals.
      continue
    }
    const eventName = CODEX_EVENT_NAME_BY_LABEL[parsed.eventLabel]
    const runtimeDefinitions = runtimeConfig.hooks[eventName]
    const definition = Array.isArray(runtimeDefinitions)
      ? runtimeDefinitions[parsed.groupIndex]
      : undefined
    const hook = Array.isArray(definition?.hooks)
      ? definition.hooks[parsed.handlerIndex]
      : undefined
    // Keep managed-hook trust confined to the runtime home.
    if (!definition || !hook?.command || isManagedCommand(hook.command)) {
      continue
    }
    const runtimeEntry = createCodexHookTrustEntry(
      canonicalRuntimeHooksPath,
      eventName,
      parsed.groupIndex,
      parsed.handlerIndex,
      definition,
      hook
    )
    if (!runtimeEntry) {
      continue
    }
    collectSystemPromotionTargets(
      promotions,
      systemHooksPath,
      systemConfig.hooks,
      eventName,
      getCodexUserHookMirrorSignature(runtimeEntry),
      isManagedCommand,
      state.trustedHash,
      state.enabled ?? true
    )
  }
  if (promotions.length > 0) {
    const baseline = observeCodexSettingsBaseline(runtimeHomePath)
    if (
      baseline.kind === 'indeterminate' ||
      (baseline.kind === 'present' &&
        (baseline.baseline.pending || baseline.baseline.source?.identity !== source?.identity))
    ) {
      return
    }
    upsertHookTrustEntries(join(systemHomePath, 'config.toml'), promotions)
  }
}

// Match by content because runtime positions differ; promote to every identical system hook.
function collectSystemPromotionTargets(
  promotions: CodexTrustEntry[],
  systemHooksPath: string,
  systemHooks: Record<string, HookDefinition[]>,
  eventName: string,
  signature: string,
  isManagedCommand: (command: string | undefined) => boolean,
  trustedHash: string,
  enabled: boolean
): void {
  const systemDefinitions = systemHooks[eventName]
  if (!Array.isArray(systemDefinitions)) {
    return
  }
  systemDefinitions.forEach((systemDefinition, groupIndex) => {
    const hooks = Array.isArray(systemDefinition.hooks) ? systemDefinition.hooks : []
    hooks.forEach((systemHook, handlerIndex) => {
      if (isManagedCommand(systemHook.command)) {
        return
      }
      const systemEntry = createCodexHookTrustEntry(
        systemHooksPath,
        eventName,
        groupIndex,
        handlerIndex,
        systemDefinition,
        systemHook
      )
      if (!systemEntry || getCodexUserHookMirrorSignature(systemEntry) !== signature) {
        return
      }
      promotions.push({ ...systemEntry, trustedHash, enabled })
    })
  })
}
