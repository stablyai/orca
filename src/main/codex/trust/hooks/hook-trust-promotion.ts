import { isPlainRecord } from '#shared/validation/plain-record'
import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { rmSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { assertGuardedFileCurrent } from '../../../filesystem/concurrent-file-edit-guard'
import { join } from 'node:path'
import { createManagedCommandMatcher } from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type {
  HookCommandConfig,
  HookDefinition
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { isLoadableToml } from '../../../agent-hooks/installation/configuration/loadable-toml'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  editLoadableHookTrustConfig,
  readHookTrustEntries,
  type CodexEventLabel,
  type CodexHookTrustWrite,
  type CodexTrustEntry
} from '../toml/config-toml-trust'
import { upsertHookTrustContent } from '../toml/config-toml-hook-trust-edit'
import { CodexHookTrustEntryMap, readHookTrustContent } from '../toml/config-toml-hook-trust-read'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  computeCodexTrustKey as computeTrustKey,
  computeCodexTrustedHash as computeTrustedHash,
  getCodexTrustHashToWrite,
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup,
  parseCodexTrustKey as parseTrustKey
} from '../identity/codex-trust-identity'
import {
  CODEX_EVENT_NAME_BY_LABEL,
  createCodexUserHookEntry,
  getCodexUserHookMirrorSignature,
  getCodexManagedScriptFileName,
  type CodexUserHookEntry
} from '../../hooks/definitions/codex-hook-identity'
import {
  getTrustedSystemHookHashesByEvent,
  resolveTrustedSystemHookState
} from './codex-system-hook-trust-state'

// Promote runtime approvals before mirroring so users do not have to approve them on every launch.

type HookTrustProvenanceEntry = {
  trustedHash?: string
  enabled?: boolean
}

type HookTrustProvenanceFile = {
  version: 1 | 2
  entries: Record<string, HookTrustProvenanceEntry>
}

type HookTrustProvenance = { version: number; entries: Map<string, HookTrustProvenanceEntry> }

// Version 1 snapshots could not record these events, so a missing entry there proves nothing.
const EVENTS_UNRECORDED_BY_PROVENANCE_V1: ReadonlySet<CodexEventLabel> = new Set(['session_end'])

const CODEX_DEFAULT_ADDITIONAL_CONTEXT_LIMIT = 2500

const EVENTS_WITH_ADDITIONAL_CONTEXT: ReadonlySet<CodexEventLabel> = new Set([
  'pre_tool_use',
  'post_tool_use',
  'session_start',
  'user_prompt_submit',
  'subagent_start'
])

/** Matches discovery.rs: true when Codex hashes a handler field that computeTrustedHash omits. */
function codexHashDiffersFromOrcaHash(
  hook: HookCommandConfig,
  eventLabel: CodexEventLabel
): boolean {
  const windowsCommand = hook.commandWindows ?? hook.command_windows ?? hook.command
  const contextLimit = hook.additionalContextLimit ?? CODEX_DEFAULT_ADDITIONAL_CONTEXT_LIMIT
  return (
    (process.platform === 'win32' && windowsCommand !== hook.command) ||
    (hook.onFailure ?? null) !== null ||
    hook.includeWorkspaceRoots === true ||
    (contextLimit !== CODEX_DEFAULT_ADDITIONAL_CONTEXT_LIMIT &&
      EVENTS_WITH_ADDITIONAL_CONTEXT.has(eventLabel))
  )
}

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
    return { version: typeof version === 'number' ? version : 1, entries: result }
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
  runtimeHomePath: string = getOrcaManagedCodexHomePath()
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
    const file: HookTrustProvenanceFile = { version: 2, entries }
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
  runtimeHomePath: string = getOrcaManagedCodexHomePath()
): boolean {
  try {
    promoteCodexRuntimeHookApprovalsToSystemUnsafe(runtimeHomePath)
    return true
  } catch (error) {
    // Promotion failures must not block hook installation or Codex launch.
    console.warn('[codex-hook-promotion] failed to promote runtime hook approvals', error)
    return false
  }
}

function promoteCodexRuntimeHookApprovalsToSystemUnsafe(runtimeHomePath: string): void {
  const systemHomePath = getSystemCodexHomePath()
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
  if (!provenance) {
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

  const promotions: CodexHookTrustWrite[] = []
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
    if (!definition || !hook || isManagedCommand(hook.command)) {
      continue
    }
    const runtimeEntry = createCodexUserHookEntry(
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
    const systemHooks = systemConfig.hooks
    editLoadableHookTrustConfig(join(systemHomePath, 'config.toml'), 'seed', (existing) => {
      const displaced = collectDisplacedCommandHookTrust(
        existing,
        promotions,
        systemHooksPath,
        systemHooks,
        isManagedCommand
      )
      const updated = upsertHookTrustContent(existing, [...promotions, ...displaced])
      // An inline approval at a displaced hook's position must not cost the user the new approval.
      return displaced.length === 0 || isLoadableToml(updated)
        ? updated
        : upsertHookTrustContent(existing, promotions)
    })
  }
}

/** Approved command hooks whose hash sits at an old position these promotions overwrite. */
function collectDisplacedCommandHookTrust(
  existingToml: string,
  promotions: readonly CodexHookTrustWrite[],
  systemHooksPath: string,
  systemHooks: Record<string, HookDefinition[]>,
  isManagedCommand: (command: string | undefined) => boolean
): CodexHookTrustWrite[] {
  const trust = new CodexHookTrustEntryMap(readHookTrustContent(existingToml))
  const promotedKeys = new Set(promotions.map(computeTrustKey))
  const hashesBefore = getTrustedSystemHookHashesByEvent(systemHooksPath, trust)
  const disabledHashes = new Set<string>()
  for (const [key, state] of trust) {
    const sourcePath = parseTrustKey(key)?.sourcePath
    if (
      state.enabled === false &&
      state.trustedHash &&
      sourcePath &&
      codexHookSourcePathsEqual(sourcePath, systemHooksPath)
    ) {
      disabledHashes.add(state.trustedHash)
    }
  }
  let intact: (CodexTrustEntry & { trustedHash: string })[] = []
  const ambiguous: CodexUserHookEntry[] = []
  for (const eventLabel of new Set(promotions.map((promotion) => promotion.eventLabel))) {
    const eventName = CODEX_EVENT_NAME_BY_LABEL[eventLabel]
    const entries = listSystemUserHookEntries(
      systemHooksPath,
      systemHooks,
      eventName,
      (hook) => !isManagedCommand(hook.command) && !codexHashDiffersFromOrcaHash(hook, eventLabel)
    ).filter((entry) => entry.command !== undefined)
    for (const [hash, [entry, ...duplicates]] of Map.groupBy(entries, computeTrustedHash)) {
      if (!entry || promotedKeys.has(computeTrustKey(entry))) {
        continue
      }
      if (duplicates.length > 0) {
        ambiguous.push(entry, ...duplicates)
        continue
      }
      const state = resolveTrustedSystemHookState(entry, trust, hashesBefore)
      // Any other hash belongs to different content, so the hook is not approved.
      if (state?.trustedHash !== hash) {
        continue
      }
      // A hash cannot tell which identical copy was disabled, so mixed copies are not moved.
      if (state.enabled && disabledHashes.has(hash)) {
        ambiguous.push(entry)
      } else {
        intact.push({ ...entry, ...state })
      }
    }
  }

  const displaced: CodexHookTrustWrite[] = []
  let written: readonly CodexHookTrustWrite[] = promotions
  let ambiguousAfterPromotions: ReturnType<typeof resolveTrustedSystemHookState>[] | undefined
  // Each re-keyed hook can overwrite the old position of another shifted hook.
  while (written.length > 0) {
    for (const write of written) {
      trust.set(computeTrustKey(write), {
        trustedHash: getCodexTrustHashToWrite(write),
        enabled: write.enabled
      })
    }
    const hashes = getTrustedSystemHookHashesByEvent(systemHooksPath, trust)
    const ambiguousStates = ambiguous.map((hook) =>
      resolveTrustedSystemHookState(hook, trust, hashes)
    )
    ambiguousAfterPromotions ??= ambiguousStates
    // Re-keying must not overwrite the only approval of a hook that cannot be moved itself.
    if (!isDeepStrictEqual(ambiguousStates, ambiguousAfterPromotions)) {
      return []
    }
    const { lost = [], kept = [] } = Object.groupBy(intact, (hook) => {
      const state = resolveTrustedSystemHookState(hook, trust, hashes)
      return state?.trustedHash === hook.trustedHash && state.enabled === hook.enabled
        ? 'kept'
        : 'lost'
    })
    displaced.push(...lost)
    intact = kept
    written = lost
  }
  return displaced
}

// Match by content because runtime positions differ; promote to every identical system hook.
function collectSystemPromotionTargets(
  promotions: CodexHookTrustWrite[],
  systemHooksPath: string,
  systemHooks: Record<string, HookDefinition[]>,
  eventName: string,
  signature: string,
  isManagedCommand: (command: string | undefined) => boolean,
  trustedHash: string,
  enabled: boolean
): void {
  for (const systemEntry of listSystemUserHookEntries(
    systemHooksPath,
    systemHooks,
    eventName,
    (hook) => !isManagedCommand(hook.command)
  )) {
    if (getCodexUserHookMirrorSignature(systemEntry) === signature) {
      promotions.push({ ...systemEntry, trustedHash, enabled })
    }
  }
}

function listSystemUserHookEntries(
  systemHooksPath: string,
  systemHooks: Record<string, HookDefinition[]>,
  eventName: string,
  includesHook: (hook: HookCommandConfig) => boolean
): CodexUserHookEntry[] {
  const definitions = systemHooks[eventName]
  if (!Array.isArray(definitions)) {
    return []
  }
  return definitions.flatMap((definition, groupIndex) => {
    const hooks =
      isPlainRecord(definition) && Array.isArray(definition.hooks) ? definition.hooks : []
    return hooks.flatMap((hook, handlerIndex) => {
      const entry =
        isPlainRecord(hook) && includesHook(hook)
          ? createCodexUserHookEntry(
              systemHooksPath,
              eventName,
              groupIndex,
              handlerIndex,
              definition,
              hook
            )
          : null
      return entry ? [entry] : []
    })
  })
}
