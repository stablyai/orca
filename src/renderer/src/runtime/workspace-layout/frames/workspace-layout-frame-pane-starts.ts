// Status-only start/resume frames update maps without pane trees, preserving mounted views.

import type { AppState } from '@/store/types'
import type {
  TerminalPaneLaunchStatus,
  TerminalPaneResumeOutcome,
  TerminalPaneStart
} from '@/store/terminals/terminal-state'
import { paneKeyOf } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type {
  PublishedPane,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

type PaneStarts = AppState['terminalPaneStartsByPaneKey']
type ShownByKey = Map<string, ReadonlySet<string>>

/** The pane keys each workspace last showed, per map, so a fact that ended drops from it. */
export type FramePaneFactsShown = {
  starts: ShownByKey
  resumeOutcomes: ShownByKey
  launchStatuses: ShownByKey
}

export function framePaneFactsShown(): FramePaneFactsShown {
  return { starts: new Map(), resumeOutcomes: new Map(), launchStatuses: new Map() }
}

type PaneFact<T> = {
  of: (pane: PublishedPane) => T | null
  same: (a: T | undefined, b: T) => boolean
}

const START: PaneFact<TerminalPaneStart> = {
  of: (pane) =>
    pane.status
      ? { status: pane.status, ...(pane.statusReason ? { reason: pane.statusReason } : {}) }
      : null,
  same: (a, b) => a?.status === b.status && a.reason === b.reason
}

const RESUME_OUTCOME: PaneFact<TerminalPaneResumeOutcome> = {
  of: ({ resumeOutcome: outcome, ptyId, ptyGeneration }) =>
    outcome && ptyId
      ? { ptyId, ...(ptyGeneration !== undefined ? { ptyGeneration } : {}), outcome }
      : null,
  same: (a, b) =>
    a?.ptyId === b.ptyId && a.ptyGeneration === b.ptyGeneration && a.outcome === b.outcome
}

const LAUNCH_STATUS: PaneFact<TerminalPaneLaunchStatus> = {
  of: ({ launchStatus: status, ptyId }) => (status && ptyId ? { ptyId, status } : null),
  same: (a, b) =>
    a?.ptyId === b.ptyId && a.status.agent === b.status.agent && a.status.prompt === b.status.prompt
}

function factsOf<T>(
  layout: PublishedWorkspaceLayout | undefined,
  fact: PaneFact<T>
): Map<string, T> {
  const facts = new Map<string, T>()
  for (const tab of layout?.tabs ?? []) {
    for (const pane of tab.terminal?.panes ?? []) {
      const found = fact.of(pane)
      if (found) {
        facts.set(paneKeyOf(tab.entityId, pane.leafId), found)
      }
    }
  }
  return facts
}

function paneFactsWithFrames<T>(
  current: Record<string, T>,
  keys: Iterable<string>,
  frames: Readonly<Record<string, PublishedWorkspaceLayout | undefined>>,
  shownByKey: ShownByKey,
  fact: PaneFact<T>
): Record<string, T> {
  let next = current
  const write = (): Record<string, T> => (next === current ? { ...current } : next)
  for (const key of keys) {
    const now = factsOf(frames[key], fact)
    for (const paneKey of shownByKey.get(key) ?? []) {
      if (!now.has(paneKey) && paneKey in next) {
        next = write()
        delete next[paneKey]
      }
    }
    for (const [paneKey, found] of now) {
      if (!fact.same(next[paneKey], found)) {
        next = write()
        next[paneKey] = found
      }
    }
    if (now.size > 0) {
      shownByKey.set(key, new Set(now.keys()))
    } else {
      shownByKey.delete(key)
    }
  }
  return next
}

/** Return current on no-op; update shownByKey in place so ended/bound/removed starts leave the map. */
export function paneStartsWithFrames(
  current: PaneStarts,
  keys: Iterable<string>,
  frames: Readonly<Record<string, PublishedWorkspaceLayout | undefined>>,
  shownByKey: ShownByKey
): PaneStarts {
  return paneFactsWithFrames(current, keys, frames, shownByKey, START)
}

/** Returns the store patch for `changed` workspaces' pane starts/outcomes/launches; empty on no-op. */
export function framePaneStartsPatch(
  state: Pick<
    AppState,
    | 'terminalPaneStartsByPaneKey'
    | 'terminalPaneResumeOutcomesByPaneKey'
    | 'terminalPaneLaunchStatusesByPaneKey'
  >,
  changed: readonly string[],
  cache: Readonly<Record<string, PublishedWorkspaceLayout | undefined>>,
  shown: FramePaneFactsShown
): Partial<AppState> {
  if (
    changed.length === 0 &&
    shown.starts.size === 0 &&
    shown.resumeOutcomes.size === 0 &&
    shown.launchStatuses.size === 0
  ) {
    return {}
  }
  const keysOf = (shownByKey: ShownByKey): readonly string[] => {
    if (shownByKey.size === 0) {
      return changed
    }
    let extra: string[] | null = null
    for (const key of shownByKey.keys()) {
      if (!(key in cache)) {
        extra ??= [...changed]
        extra.push(key)
      }
    }
    return extra ?? changed
  }
  const starts = state.terminalPaneStartsByPaneKey
  const nextStarts = paneStartsWithFrames(starts, keysOf(shown.starts), cache, shown.starts)
  const outcomes = state.terminalPaneResumeOutcomesByPaneKey
  const nextOutcomes = paneFactsWithFrames(
    outcomes,
    keysOf(shown.resumeOutcomes),
    cache,
    shown.resumeOutcomes,
    RESUME_OUTCOME
  )
  const launches = state.terminalPaneLaunchStatusesByPaneKey
  const nextLaunches = paneFactsWithFrames(
    launches,
    keysOf(shown.launchStatuses),
    cache,
    shown.launchStatuses,
    LAUNCH_STATUS
  )
  if (nextStarts === starts && nextOutcomes === outcomes && nextLaunches === launches) {
    return {}
  }
  return {
    ...(nextStarts !== starts ? { terminalPaneStartsByPaneKey: nextStarts } : {}),
    ...(nextOutcomes !== outcomes ? { terminalPaneResumeOutcomesByPaneKey: nextOutcomes } : {}),
    ...(nextLaunches !== launches ? { terminalPaneLaunchStatusesByPaneKey: nextLaunches } : {})
  }
}

/** Shows the starts of the `changed` workspaces, and drops those of workspaces main stopped sending. */
export function showFramePaneStarts(
  store: { getState: () => AppState; setState: (patch: Partial<AppState>) => void },
  changed: readonly string[],
  cache: Readonly<Record<string, PublishedWorkspaceLayout | undefined>>,
  shown: FramePaneFactsShown
): void {
  const patch = framePaneStartsPatch(store.getState(), changed, cache, shown)
  if (Object.keys(patch).length > 0) {
    store.setState(patch)
  }
}
