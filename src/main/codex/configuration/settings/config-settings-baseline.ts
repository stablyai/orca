import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { JsonTextStructureCapacityError } from '#shared/json-stream/json-text-structure-limit'
import { NodeFileReadTooLargeError } from '#shared/file-content/node-bounded-file-reader'
import { join } from 'node:path'
import { readAgentStateFileSync, readAgentStateJsonFileSync } from '../agent-state-file-reader'
import {
  writeFileAtomically,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import type { CodexRegistrationPromotion } from './config-plugin-registration-promotion'
import { isPlainRecord } from '#shared/validation/plain-record'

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

type CodexGuestCarriedRegistration = {
  promotion: CodexRegistrationPromotion
  system: string | null
  identity: string | null
}

const EMPTY_GUEST_CARRY_FORWARD: CodexGuestCarryForward = {
  settings: new Map(),
  registrations: []
}

export function isGuestCarryForwardEmpty(carry: CodexGuestCarryForward): boolean {
  return carry.settings.size === 0 && carry.registrations.length === 0
}

const SETTINGS_BASELINE_FILE = '.orca-config-settings-baseline.json'

export type CodexSettingsConflict = {
  runtime: string | null
  system: string | null
}

export type CodexSettingsBaseline = {
  settings: ReadonlyMap<string, string | null>
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
  /** Absent registrations were never mirrored, so runtime-only tables count as additions. */
  registrations: ReadonlyMap<string, ReadonlyMap<string, string>>
  /** MCP server names the last mirror copied from the canonical source. */
  mcpServers: ReadonlySet<string>
  mcpServerRoot: boolean
  /** Folder refusals the last mirror copied from ~/.codex; any other refusal is the runtime's own. */
  mirroredRefusals: ReadonlySet<string>
  /** Tool approvals ~/.codex held at the last mirror; absent when unknown, as in older baselines. */
  mirroredToolApprovals?: ReadonlySet<string> | null
  /** False for baselines from before Orca recorded which plugin tables it mirrored. */
  tracksRegistrations?: boolean
  /** Read-only: kept values a one-way WSL build left; the next two-way pass promotes them and drops this. */
  guestCarryForward?: CodexGuestCarryForward
  /** Set once a pass found ~/.codex outside any WSL distro, so clean passes need not resolve it again. */
  nativeSource?: boolean
}

type StoredGuestCarryForward = {
  settings?: Record<string, { raw: string; system: string | null }>
  registrations?: CodexGuestCarriedRegistration[]
}

type StoredSettingsBaseline = {
  version: 1 | 2 | 3
  settings: Record<string, string | null>
  conflicts?: Record<string, CodexSettingsConflict>
  registrations?: Record<string, Record<string, string>>
  mcpServers?: string[]
  mcpServerRoot?: boolean
  mirroredRefusals?: string[]
  mirroredToolApprovals?: string[]
  guestCarryForward?: StoredGuestCarryForward
  nativeSource?: boolean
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
    const parsed: unknown = readAgentStateJsonFileSync(baselinePath)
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
      settings,
      conflicts,
      registrations: readStoredRegistrations(parsed.registrations),
      mcpServers: readStoredNames(parsed.mcpServers),
      // Older mirrors owned the whole MCP root; retain that removal policy for one pass.
      mcpServerRoot: parsed.mcpServers === undefined || parsed.mcpServerRoot === true,
      mirroredRefusals: readStoredNames(parsed.mirroredRefusals),
      mirroredToolApprovals: Array.isArray(parsed.mirroredToolApprovals)
        ? readStoredNames(parsed.mirroredToolApprovals)
        : null,
      // Version 3 came with registration tracking.
      tracksRegistrations: parsed.version === 3,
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
  if (!isPlainRecord(stored)) {
    return EMPTY_GUEST_CARRY_FORWARD
  }
  const { settings, registrations } = stored
  return {
    settings: new Map(
      Object.entries(isPlainRecord(settings) ? settings : {}).filter(
        (entry): entry is [string, { raw: string; system: string | null }] =>
          isPlainRecord(entry[1]) &&
          typeof entry[1].raw === 'string' &&
          (typeof entry[1].system === 'string' || entry[1].system === null)
      )
    ),
    registrations: (Array.isArray(registrations) ? registrations : []).filter(
      (entry: unknown): entry is CodexGuestCarriedRegistration =>
        isPlainRecord(entry) &&
        (typeof entry.system === 'string' || entry.system === null) &&
        (typeof entry.identity === 'string' || entry.identity === null) &&
        isStoredRegistrationPromotion(entry.promotion)
    )
  }
}

function isStoredRegistrationPromotion(value: unknown): value is CodexRegistrationPromotion {
  if (!isPlainRecord(value) || typeof value.key !== 'string') {
    return false
  }
  return value.kind === 'append'
    ? typeof value.block === 'string'
    : value.kind === 'field' &&
        typeof value.field === 'string' &&
        (typeof value.raw === 'string' || value.raw === null)
}

function readStoredNames(stored: string[] | undefined): ReadonlySet<string> {
  return new Set((stored ?? []).filter((name): name is string => typeof name === 'string'))
}

function readStoredRegistrations(
  stored: Record<string, Record<string, string>> | undefined
): Map<string, ReadonlyMap<string, string>> {
  const registrations = new Map<string, ReadonlyMap<string, string>>()
  for (const [key, fields] of Object.entries(stored ?? {})) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      continue
    }
    registrations.set(
      key,
      new Map(
        Object.entries(fields).filter((entry): entry is [string, string] => {
          return typeof entry[1] === 'string'
        })
      )
    )
  }
  return registrations
}

/** Invalid or oversized derived state can be rebuilt after a successful read. */
function isRebuildableBaselineError(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    error instanceof JsonTextStructureCapacityError ||
    error instanceof NodeFileReadTooLargeError
  )
}

/** False when another writer saved the baseline meanwhile. */
export function writeCodexSettingsBaseline(
  runtimeHomePath: string,
  baseline: CodexSettingsBaseline,
  previousToolApprovals?: ReadonlySet<string> | null
): boolean {
  const file: StoredSettingsBaseline = {
    version: 3,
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
  if (baseline.mirroredRefusals.size > 0) {
    file.mirroredRefusals = [...baseline.mirroredRefusals]
  }
  if (baseline.mirroredToolApprovals) {
    file.mirroredToolApprovals = [...baseline.mirroredToolApprovals]
  }
  if (baseline.nativeSource) {
    file.nativeSource = true
  }
  const approvals = baseline.mirroredToolApprovals
  return editStoredCodexBaseline(runtimeHomePath, (stored) => {
    if (approvals) {
      file.mirroredToolApprovals = withApprovalsRecordedSince(
        stored,
        previousToolApprovals,
        approvals
      )
    }
    return file
  })
}

/** Another pass records its approvals before its config.toml, so this pass must not drop them. */
function withApprovalsRecordedSince(
  stored: StoredSettingsBaseline | null,
  previous: ReadonlySet<string> | null | undefined,
  next: ReadonlySet<string>
): string[] {
  const recorded = readStoredNames(stored?.mirroredToolApprovals)
  return [...next.union(recorded.difference(previous ?? new Set()))]
}

/** Gets null for an absent or invalid baseline; returns null to leave the file alone. */
type StoredBaselineEdit = (stored: StoredSettingsBaseline | null) => StoredSettingsBaseline | null

/**
 * Drop the native-source mark a clean pass trusted once a later check finds otherwise. Skipped
 * unless the baseline still carries that mark, so a newer pass's record always wins.
 */
export const retireCodexNativeSourceMark: StoredBaselineEdit = (stored) =>
  stored?.nativeSource === true ? { ...stored, nativeSource: undefined } : null

/** Record the permissions a one-way refresh copied; the rest of the baseline must not advance. */
export function recordMirroredCodexPermissions(
  mirroredRefusals: ReadonlySet<string>,
  mirroredToolApprovals: ReadonlySet<string> | null,
  previousToolApprovals: ReadonlySet<string> | null | undefined
): StoredBaselineEdit {
  return (stored) =>
    stored && {
      ...stored,
      mirroredRefusals: [...mirroredRefusals],
      mirroredToolApprovals: mirroredToolApprovals
        ? withApprovalsRecordedSince(stored, previousToolApprovals, mirroredToolApprovals)
        : undefined
    }
}

/**
 * Record approvals before config.toml gains them: a pass cut off in between can then only ask once
 * more, never keep an approval ~/.codex withdrew.
 */
export function recordToolApprovalsAhead(
  previous: ReadonlySet<string> | null | undefined,
  next: ReadonlySet<string> | null
): StoredBaselineEdit {
  return (stored) => {
    if (!stored && previous) {
      throw new Error('The Codex settings baseline disappeared during a sync')
    }
    // No record means the next pass keeps no approval, so nothing is owed.
    if (!stored || !Array.isArray(stored.mirroredToolApprovals)) {
      return null
    }
    const recorded = readStoredNames(stored.mirroredToolApprovals)
    return { ...stored, mirroredToolApprovals: next ? [...next.union(recorded)] : undefined }
  }
}

/** False when another writer saved the baseline meanwhile. */
export function editStoredCodexBaseline(
  runtimeHomePath: string,
  edit: StoredBaselineEdit
): boolean {
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  let existing: string | null = null
  let oversized = false
  try {
    existing = readAgentStateFileSync(baselinePath)
  } catch (error) {
    // Preserve state that could not be read; only absent or invalid state can be replaced.
    oversized = isRebuildableBaselineError(error)
    if (!oversized && !isDefinitiveAbsence(error)) {
      throw error
    }
  }
  const next = edit(existing === null ? null : parseStoredSettingsBaseline(existing))
  const serialized = next && `${JSON.stringify(next, null, 2)}\n`
  // Avoid disk metadata churn during repeated launch preparation.
  if (serialized === null || serialized === existing) {
    return true
  }
  // The guard compares bytes, which text decoded from damaged UTF-8 never matches.
  if (oversized || existing?.includes('\uFFFD')) {
    writeFileAtomically(baselinePath, serialized, { mode: 0o600 })
    return true
  }
  // Its content comes from this read, so a baseline another thread saved since must win.
  return writeFileAtomicallyIfUnchanged(baselinePath, existing, serialized, { mode: 0o600 })
}

function parseStoredSettingsBaseline(text: string): StoredSettingsBaseline | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isStoredSettingsBaseline(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function getCodexSettingsBaselinePath(runtimeHomePath: string): string {
  return join(runtimeHomePath, SETTINGS_BASELINE_FILE)
}

function isStoredSettingsBaseline(value: unknown): value is StoredSettingsBaseline {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const candidate = value as Partial<StoredSettingsBaseline>
  return (
    (candidate.version === 1 || candidate.version === 2 || candidate.version === 3) &&
    !!candidate.settings &&
    typeof candidate.settings === 'object' &&
    !Array.isArray(candidate.settings)
  )
}
