import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { join } from 'node:path'
import { readAgentStateFileSync } from '../agent-state-file-reader'
import { observeAgentStateFile } from '../codex-path-observation'
import {
  writeFileAtomically,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import {
  hasValidStoredBaseline,
  isRebuildableBaselineError,
  isStoredSettingsBaseline,
  parseStoredCodexSettingsBaseline,
  serializeCodexSettingsBaseline,
  type CodexSettingsBaseline
} from './config-settings-baseline-codec'

export {
  EMPTY_GUEST_CARRY_FORWARD,
  isGuestCarryForwardEmpty,
  type CodexGuestCarriedRegistration,
  type CodexGuestCarryForward,
  type CodexSettingsBaseline,
  type CodexSettingsConflict
} from './config-settings-baseline-codec'

const SETTINGS_BASELINE_FILE = '.orca-config-settings-baseline.json'

/** Unreadable baselines stall the mirror; absent or invalid baselines can be rebuilt. */
export type CodexSettingsBaselineObservation =
  | { kind: 'present'; baseline: CodexSettingsBaseline }
  | { kind: 'absent' }
  | { kind: 'indeterminate' }

export type ObservedCodexSettingsBaselineState =
  | { kind: 'absent' }
  | { kind: 'content'; raw: string }
  | { kind: 'rebuildable' }

export type CodexSettingsBaselineContentObservation =
  | { kind: 'present'; baseline: CodexSettingsBaseline; state: ObservedCodexSettingsBaselineState }
  | { kind: 'absent'; state: ObservedCodexSettingsBaselineState }
  | { kind: 'indeterminate' }

export function observeCodexSettingsBaselineWithContent(
  runtimeHomePath: string
): CodexSettingsBaselineContentObservation {
  return readParsedCodexSettingsBaseline(getCodexSettingsBaselinePath(runtimeHomePath))
}

export function matchesObservedCodexSettingsBaseline(
  runtimeHomePath: string,
  expected: ObservedCodexSettingsBaselineState
): boolean {
  const observation = observeAgentStateFile(getCodexSettingsBaselinePath(runtimeHomePath))
  if (observation.kind === 'absent') {
    return expected.kind === 'absent' || expected.kind === 'rebuildable'
  }
  if (observation.kind === 'indeterminate') {
    return expected.kind === 'rebuildable' && isRebuildableBaselineError(observation.error)
  }
  if (expected.kind === 'content') {
    return observation.value === expected.raw
  }
  return expected.kind === 'rebuildable' && !hasValidStoredBaseline(observation.value)
}

export function observeCodexSettingsBaseline(
  runtimeHomePath: string
): CodexSettingsBaselineObservation {
  const observation = observeCodexSettingsBaselineWithContent(runtimeHomePath)
  return observation.kind === 'present'
    ? { kind: 'present', baseline: observation.baseline }
    : { kind: observation.kind }
}

/** Absent and unreadable both collapse to `null`; use the observation to tell them apart. */
export function readCodexSettingsBaseline(runtimeHomePath: string): CodexSettingsBaseline | null {
  const observation = observeCodexSettingsBaseline(runtimeHomePath)
  return observation.kind === 'present' ? observation.baseline : null
}

function readParsedCodexSettingsBaseline(
  baselinePath: string
): CodexSettingsBaselineContentObservation {
  const observation = observeAgentStateFile(baselinePath)
  if (observation.kind === 'absent') {
    return { kind: 'absent', state: { kind: 'absent' } }
  }
  if (observation.kind === 'indeterminate') {
    return isRebuildableBaselineError(observation.error)
      ? { kind: 'absent', state: { kind: 'rebuildable' } }
      : { kind: 'indeterminate' }
  }
  try {
    const baseline = parseStoredCodexSettingsBaseline(observation.value)
    return baseline
      ? { kind: 'present', state: { kind: 'content', raw: observation.value }, baseline }
      : { kind: 'absent', state: { kind: 'rebuildable' } }
  } catch (error) {
    return isRebuildableBaselineError(error)
      ? { kind: 'absent', state: { kind: 'rebuildable' } }
      : { kind: 'indeterminate' }
  }
}

export function writeCodexSettingsBaseline(
  runtimeHomePath: string,
  baseline: CodexSettingsBaseline,
  expectedBaseline?: ObservedCodexSettingsBaselineState,
  canAdvanceDivergedBaseline?: () => boolean
): boolean {
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const serialized = serializeCodexSettingsBaseline(baseline)
  let existing: string | null = null
  let unreadableRebuildable = false
  try {
    existing = readAgentStateFileSync(baselinePath)
  } catch (error) {
    // Preserve state that could not be read; only absent or invalid state can be replaced.
    if (!isDefinitiveAbsence(error) && !isRebuildableBaselineError(error)) {
      throw error
    }
    unreadableRebuildable = isRebuildableBaselineError(error)
  }
  let casExpected: string | null | undefined
  if (expectedBaseline) {
    const isInvalidExisting =
      unreadableRebuildable || (existing !== null && !hasValidStoredBaseline(existing))
    const matchesExpected =
      expectedBaseline.kind === 'absent'
        ? existing === null && !unreadableRebuildable
        : expectedBaseline.kind === 'content'
          ? !unreadableRebuildable && existing === expectedBaseline.raw
          : existing === null || isInvalidExisting
    if (matchesExpected) {
      casExpected = expectedBaseline.kind === 'rebuildable' ? undefined : existing
    } else {
      if (!canAdvanceDivergedBaseline?.()) {
        return false
      }
      casExpected = isInvalidExisting ? undefined : existing
    }
  }
  // Avoid disk metadata churn during repeated launch preparation.
  if (existing === serialized) {
    return true
  }
  if (casExpected !== undefined) {
    return writeFileAtomicallyIfUnchanged(baselinePath, casExpected, serialized, { mode: 0o600 })
  }
  // Atomic: a cut-off write must leave the previous file whole.
  writeFileAtomically(baselinePath, serialized, { mode: 0o600 })
  return true
}

/**
 * Drop the native-source mark a clean pass trusted once a later check finds otherwise. Skipped
 * unless the baseline still carries that mark, so a newer pass's record always wins.
 */
export function retireCodexNativeSourceMark(runtimeHomePath: string): void {
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const existing = readAgentStateFileSync(baselinePath)
  const parsed: unknown = JSON.parse(existing)
  if (!isStoredSettingsBaseline(parsed) || parsed.nativeSource !== true) {
    return
  }
  const { nativeSource: _retired, ...next } = parsed
  // Its content comes from this read, so a baseline another thread saved since must win.
  writeFileAtomicallyIfUnchanged(baselinePath, existing, `${JSON.stringify(next, null, 2)}\n`, {
    mode: 0o600
  })
}

export function getCodexSettingsBaselinePath(runtimeHomePath: string): string {
  return join(runtimeHomePath, SETTINGS_BASELINE_FILE)
}
