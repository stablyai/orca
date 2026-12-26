import { googleSetupRunActive, type GoogleSetupRun } from '../../shared/google/google-setup-run'

export type GoogleSetupRunMap = Record<string, GoogleSetupRun>

export const EMPTY_GOOGLE_SETUP_RUN_MAP: GoogleSetupRunMap = Object.freeze({})
const EMPTY_ACTIVE_RUNS: readonly GoogleSetupRun[] = Object.freeze([])

const activeRunsBySnapshot = new WeakMap<GoogleSetupRunMap, readonly GoogleSetupRun[]>()

export function activeGoogleSetupRunsOf(
  runs: GoogleSetupRunMap | undefined
): readonly GoogleSetupRun[] {
  if (!runs) {
    return EMPTY_ACTIVE_RUNS
  }
  const cached = activeRunsBySnapshot.get(runs)
  if (cached) {
    return cached
  }
  let active: GoogleSetupRun[] | undefined
  for (const botId in runs) {
    if (!Object.hasOwn(runs, botId)) {
      continue
    }
    const run = runs[botId]
    if (run && googleSetupRunActive(run)) {
      ;(active ??= []).push(run)
    }
  }
  const frozen = active ? Object.freeze(active) : EMPTY_ACTIVE_RUNS
  activeRunsBySnapshot.set(runs, frozen)
  return frozen
}

/** Cached active runs across immutable saved/writing/current snapshots. */
export function listActiveGoogleSetupRuns(
  view: 'saved' | 'with-pending',
  saved: GoogleSetupRunMap,
  writing: GoogleSetupRunMap | undefined,
  current: GoogleSetupRunMap
): readonly GoogleSetupRun[] {
  const fromSaved = activeGoogleSetupRunsOf(saved)
  if (current === saved) {
    return fromSaved
  }
  if (view === 'with-pending') {
    const fromWriting = activeGoogleSetupRunsOf(writing === current ? undefined : writing)
    const fromCurrent = activeGoogleSetupRunsOf(current)
    const total = fromSaved.length + fromWriting.length + fromCurrent.length
    if (total === 0) {
      return EMPTY_ACTIVE_RUNS
    }
    if (fromSaved.length === total) {
      return fromSaved
    }
    if (fromWriting.length === total) {
      return fromWriting
    }
    if (fromCurrent.length === total) {
      return fromCurrent
    }
    return Object.freeze([...fromSaved, ...fromWriting, ...fromCurrent])
  }
  if (fromSaved.length === 0) {
    return EMPTY_ACTIVE_RUNS
  }
  const kept = fromSaved.filter((run) => Boolean(current[run.botId]))
  return kept.length === 0 ? EMPTY_ACTIVE_RUNS : Object.freeze(kept)
}
