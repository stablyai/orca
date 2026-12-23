import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { JsonTextStructureCapacityError } from '../../../../shared/json-stream/json-text-structure-limit'
import { codexHomeStateKey } from '../homes/codex-home-state'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../../../shared/file-content/node-bounded-file-reader'
import { join } from 'node:path'
import {
  MAX_AGENT_STATE_FILE_BYTES,
  readAgentStateFileSync,
  parseAgentStateJson
} from '../agent-state-file-reader'
import {
  writeFileAtomically,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import type { CodexSettingsPromotionHomes } from './config-settings-promotion'
import { resolvePromotionWriteTargetAsync } from './config-settings-promotion-write-target'
import type { CodexRegistrationPromotion } from './config-plugin-registration-promotion'
import {
  readStoredMcpServers,
  readStoredRegistrations,
  type CodexSettingsConflict,
  type PendingSourceChange
} from './config-settings-source-change-types'
export type { CodexSettingsConflict } from './config-settings-source-change-types'
export { readStoredRegistrations } from './config-settings-source-change-types'

/**
 * Tab edits a one-way WSL build (v1.4.27x) kept as marked lines in the managed copy instead of
 * writing the distro's config. Read for one release so the first two-way pass promotes them.
 */
export type CodexGuestCarryForward = {
  /** Structured key -> runtime raw, plus the distro raw it overrides. */
  settings: ReadonlyMap<string, { raw: string; system: string | null }>
  /** `system` is the distro's normalized field value (null for appends or an absent field) and `identity` its source. */
  registrations: readonly CodexGuestCarriedRegistration[]
}

export type CodexGuestCarriedRegistration = {
  promotion: CodexRegistrationPromotion
  system: string | null
  identity: string | null
}

export const EMPTY_GUEST_CARRY_FORWARD: CodexGuestCarryForward = {
  settings: new Map(),
  registrations: []
}

export function isGuestCarryForwardEmpty(carry: CodexGuestCarryForward): boolean {
  return carry.settings.size === 0 && carry.registrations.length === 0
}

const SETTINGS_BASELINE_FILE = '.orca-config-settings-baseline.json'

export type CodexSettingsBaseline = {
  resourceSourceHomeKey?: string
  resourceReconciliationPending?: boolean
  /** Exact bytes observed on disk for guarded handoffs. */
  observed?: string
  settings: ReadonlyMap<string, string | null>
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
  /** Absent registrations were never mirrored, so runtime-only tables count as additions. */
  registrations: ReadonlyMap<string, ReadonlyMap<string, string>>
  /** MCP server names the last mirror copied from the canonical source. */
  mcpServers: ReadonlySet<string>
  mcpServerRoot: boolean
  /** False for baselines from before Orca recorded which plugin tables it mirrored. */
  tracksRegistrations?: boolean
  /** Read-only: kept values a one-way WSL build left; the next two-way pass promotes them and drops this. */
  guestCarryForward?: CodexGuestCarryForward
  /** Set once a pass found ~/.codex outside any WSL distro, so clean passes need not resolve it again. */
  nativeSource?: boolean
  sourceHomeKey?: string
  pendingSourceChange?: PendingSourceChange
}

type StoredGuestCarryForward = {
  settings?: Record<string, { raw: string; system: string | null }>
  registrations?: CodexGuestCarriedRegistration[]
}

type StoredSettingsBaseline = {
  resourceSourceHomeKey?: string
  resourceReconciliationPending?: boolean
  version: 1 | 2 | 3
  settings: Record<string, string | null>
  conflicts?: Record<string, CodexSettingsConflict>
  registrations?: Record<string, Record<string, string>>
  mcpServers?: string[]
  mcpServerRoot?: boolean
  guestCarryForward?: StoredGuestCarryForward
  nativeSource?: boolean
  sourceHomeKey?: string
  pendingSourceChange?: PendingSourceChange
}

/** Unreadable baselines stall the mirror; absent or invalid baselines can be rebuilt. */
export type CodexSettingsBaselineObservation =
  | { kind: 'present'; baseline: CodexSettingsBaseline }
  | { kind: 'absent' }
  | { kind: 'indeterminate' }

export function observeCodexSettingsBaseline(
  runtimeHomePath: string
): CodexSettingsBaselineObservation {
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const baseline = readParsedCodexSettingsBaseline(baselinePath)
  if (baseline === 'unreadable') {
    return { kind: 'indeterminate' }
  }
  return baseline ? { kind: 'present', baseline } : { kind: 'absent' }
}

/** Absent and unreadable both collapse to `null`; use the observation to tell them apart. */
export function readCodexSettingsBaseline(runtimeHomePath: string): CodexSettingsBaseline | null {
  const observation = observeCodexSettingsBaseline(runtimeHomePath)
  return observation.kind === 'present' ? observation.baseline : null
}

function readParsedCodexSettingsBaseline(
  baselinePath: string
): CodexSettingsBaseline | null | 'unreadable' {
  try {
    const observed = readAgentStateFileSync(baselinePath)
    const parsed = parseAgentStateJson(observed)
    if (!isStoredSettingsBaseline(parsed)) {
      return null
    }
    const settings = new Map(
      Object.entries(parsed.settings).filter((entry): entry is [string, string | null] => {
        return typeof entry[1] === 'string' || entry[1] === null
      })
    )
    const conflicts = new Map<string, CodexSettingsConflict>()
    for (const [key, conflict] of Object.entries(parsed.conflicts ?? {})) {
      if (
        conflict &&
        (typeof conflict.runtime === 'string' || conflict.runtime === null) &&
        (typeof conflict.system === 'string' || conflict.system === null)
      ) {
        conflicts.set(key, conflict)
      }
    }
    return {
      observed,
      settings,
      conflicts,
      registrations: readStoredRegistrations(parsed.registrations),
      mcpServers: readStoredMcpServers(parsed.mcpServers),
      // Older mirrors owned the whole MCP root; retain that removal policy for one pass.
      mcpServerRoot: parsed.mcpServers === undefined || parsed.mcpServerRoot === true,
      // Version 3 came with registration tracking.
      tracksRegistrations: parsed.version === 3,
      sourceHomeKey: parsed.sourceHomeKey,
      resourceSourceHomeKey: parsed.resourceSourceHomeKey,
      resourceReconciliationPending: parsed.resourceReconciliationPending === true,
      pendingSourceChange: parsed.pendingSourceChange,
      nativeSource: parsed.nativeSource === true,
      ...(parsed.guestCarryForward !== undefined && {
        guestCarryForward: readStoredGuestCarryForward(parsed.guestCarryForward)
      })
    }
  } catch (error) {
    return isDefinitiveAbsence(error) || isRebuildableBaselineError(error) ? null : 'unreadable'
  }
}

// A malformed record still marks the home as regenerated, so nothing is carried twice.
function readStoredGuestCarryForward(stored: unknown): CodexGuestCarryForward {
  if (!isRecord(stored)) {
    return EMPTY_GUEST_CARRY_FORWARD
  }
  const { settings, registrations } = stored
  return {
    settings: new Map(
      Object.entries(isRecord(settings) ? settings : {}).filter(
        (entry): entry is [string, { raw: string; system: string | null }] =>
          isRecord(entry[1]) &&
          typeof entry[1].raw === 'string' &&
          (typeof entry[1].system === 'string' || entry[1].system === null)
      )
    ),
    registrations: (Array.isArray(registrations) ? registrations : []).filter(
      (entry: unknown): entry is CodexGuestCarriedRegistration =>
        isRecord(entry) &&
        (typeof entry.system === 'string' || entry.system === null) &&
        (typeof entry.identity === 'string' || entry.identity === null) &&
        isStoredRegistrationPromotion(entry.promotion)
    )
  }
}

function isStoredRegistrationPromotion(value: unknown): value is CodexRegistrationPromotion {
  if (!isRecord(value) || typeof value.key !== 'string') {
    return false
  }
  return value.kind === 'append'
    ? typeof value.block === 'string'
    : value.kind === 'field' &&
        typeof value.field === 'string' &&
        (typeof value.raw === 'string' || value.raw === null)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Invalid or oversized derived state can be rebuilt after a successful read. */
function isRebuildableBaselineError(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    error instanceof JsonTextStructureCapacityError ||
    error instanceof NodeFileReadTooLargeError
  )
}

export function writeCodexSettingsBaseline(
  runtimeHomePath: string,
  baseline: CodexSettingsBaseline,
  expected?: string
): string {
  const file: StoredSettingsBaseline = {
    version: 3,
    sourceHomeKey: baseline.sourceHomeKey,
    resourceSourceHomeKey: baseline.resourceSourceHomeKey,
    resourceReconciliationPending: baseline.resourceReconciliationPending || undefined,
    pendingSourceChange: baseline.pendingSourceChange,
    settings: Object.fromEntries(baseline.settings),
    mcpServers: [...baseline.mcpServers]
  }
  if (baseline.conflicts.size > 0) {
    file.conflicts = Object.fromEntries(baseline.conflicts)
  }
  if (baseline.registrations.size > 0) {
    file.registrations = Object.fromEntries(
      [...baseline.registrations].map(([key, fields]) => [key, Object.fromEntries(fields)])
    )
  }
  if (baseline.mcpServerRoot) {
    file.mcpServerRoot = true
  }
  if (baseline.nativeSource) {
    file.nativeSource = true
  }
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const serialized = `${JSON.stringify(file, null, 2)}\n`
  let existing: string | null = null
  try {
    existing = readAgentStateFileSync(baselinePath)
  } catch (error) {
    // Preserve state that could not be read; only absent or invalid state can be replaced.
    if (expected === undefined && isRebuildableBaselineError(error)) {
      writeFileAtomically(baselinePath, serialized, { mode: 0o600 })
      return serialized
    }
    if (expected !== undefined || !isDefinitiveAbsence(error)) {
      throw error
    }
  }
  if (expected !== undefined && existing !== expected) {
    throw new Error('Codex settings baseline changed during publication')
  }
  // Avoid disk metadata churn during repeated launch preparation.
  if (
    existing !== serialized &&
    !writeFileAtomicallyIfUnchanged(baselinePath, existing, serialized, { mode: 0o600 })
  ) {
    throw new Error('Codex settings baseline changed during publication')
  }
  return serialized
}

/**
 * Drop the native-source mark a clean pass trusted once a later check finds otherwise. Skipped
 * unless the baseline still carries that mark, so a newer pass's record always wins.
 */
export async function retireCodexNativeSourceMark(runtimeHomePath: string): Promise<void> {
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const existing = await readBaselineText(baselinePath)
  const parsed = parseAgentStateJson(existing)
  if (!isStoredSettingsBaseline(parsed) || parsed.nativeSource !== true) {
    return
  }
  const { nativeSource: _retired, ...next } = parsed
  // Its content comes from this read, so a baseline another thread saved since must win.
  writeFileAtomicallyIfUnchanged(baselinePath, existing, `${JSON.stringify(next, null, 2)}\n`, {
    mode: 0o600
  })
}

async function readBaselineText(path: string): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(path, MAX_AGENT_STATE_FILE_BYTES, {
    regularFileOnly: true
  })
  return buffer.toString('utf8')
}

export function getCodexSettingsBaselinePath(runtimeHomePath: string): string {
  return join(runtimeHomePath, SETTINGS_BASELINE_FILE)
}

function isStoredSettingsBaseline(value: unknown): value is StoredSettingsBaseline {
  return (
    isRecord(value) &&
    (value.version === 1 || value.version === 2 || value.version === 3) &&
    (value.sourceHomeKey === undefined || typeof value.sourceHomeKey === 'string') &&
    isRecord(value.settings)
  )
}

/** A failed refresh may reuse the same source, never a different home's policy. */
export async function assertCodexLaunchSource(
  homes: CodexSettingsPromotionHomes,
  systemHomeTarget?: string
): Promise<void> {
  try {
    const path = getCodexSettingsBaselinePath(homes.runtimeHomePath)
    const parsed = parseAgentStateJson(await readBaselineText(path))
    const source = codexHomeStateKey(homes.systemHomePath)
    const ready = isStoredSettingsBaseline(parsed) && !parsed.pendingSourceChange
    if (!ready || (parsed.sourceHomeKey ?? '') !== source) {
      throw new Error('Sync pending settings with the previous CODEX_HOME before launching Codex.')
    }
    if (
      parsed.resourceReconciliationPending ||
      (parsed.resourceSourceHomeKey !== undefined && parsed.resourceSourceHomeKey !== source)
    ) {
      throw new Error(
        'Sync global instructions and managed resources with the selected CODEX_HOME before launching Codex.'
      )
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  if (
    systemHomeTarget !== undefined &&
    (await resolvePromotionWriteTargetAsync(homes.systemHomePath)).path !== systemHomeTarget
  ) {
    throw new Error('The selected CODEX_HOME changed during launch.')
  }
}
