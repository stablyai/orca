// Start facts are live-only and expire on a new binding; failures persist until another start unless a later bind supersedes them.

import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import type {
  PaneLaunchStatus,
  PaneResumeOutcome,
  PaneStartStatus,
  PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { bindingOf, PaneLiveFacts } from './pane-live-facts'

export type PaneStartFact = { status: PaneStartStatus; reason?: string }

/** A pane's start status (layout-owner build), given the pane's current binding (`bindingOf`). */
export type PaneStartFactOf = (paneKey: string, binding: string) => PaneStartFact | null

export class PaneStartStatuses extends PaneLiveFacts<PaneStartFact> {}

/** Marks a pane whose terminal is gone as sleeping, unless a start already says how it starts. */
export function markPaneSleeping(
  statuses: PaneStartStatuses | null | undefined,
  paneKey: string
): void {
  if (statuses && !statuses.peek(paneKey)) {
    statuses.set(paneKey, { status: 'sleeping' })
  }
}

/** Whether main's resume of a pane's agent came back, set with the terminal that start made. */
export class PaneResumeOutcomes extends PaneLiveFacts<PaneResumeOutcome> {}

/** The working status a window tab's agent launch starts with, set with the terminal it started. */
export class PaneLaunchStatuses extends PaneLiveFacts<PaneLaunchStatus> {}

/** A pane's resume outcome (layout-owner build), given the pane's current binding (`bindingOf`). */
export type PaneResumeOutcomeOf = (paneKey: string, binding: string) => PaneResumeOutcome | null

/** A pane's live start facts as laid over its published copy: its start status, resume outcome or both. */
export type PaneLaidFact = Partial<PaneStartFact> & {
  resumeOutcome?: PaneResumeOutcome
  launchStatus?: PaneLaunchStatus
}

/** Where a pane's live start facts come from (layout-owner build). */
export type PaneFactSources = {
  paneStartFact?: PaneStartFactOf
  paneResumeOutcome?: PaneResumeOutcomeOf
  paneLaunchStatus?: (paneKey: string, binding: string) => PaneLaunchStatus | null
}

/** Each pane's start status and resume outcome, in tab and pane order; null for a pane with neither. */
export function paneStartFactsOf(
  layout: PublishedWorkspaceLayout,
  {
    paneStartFact: statusOf,
    paneResumeOutcome: outcomeOf,
    paneLaunchStatus: launchStatusOf
  }: PaneFactSources
): (PaneLaidFact | null)[] {
  if (!statusOf && !outcomeOf && !launchStatusOf) {
    return []
  }
  return layout.tabs.flatMap((tab) =>
    (tab.terminal?.panes ?? []).map((pane) => {
      const paneKey = `${tab.entityId}:${pane.leafId}`
      const binding = bindingOf(pane)
      const start = statusOf?.(paneKey, binding) ?? null
      const resumeOutcome = outcomeOf?.(paneKey, binding) ?? null
      const launchStatus = launchStatusOf?.(paneKey, binding) ?? null
      return resumeOutcome || launchStatus
        ? {
            ...start,
            ...(resumeOutcome ? { resumeOutcome } : {}),
            ...(launchStatus ? { launchStatus } : {})
          }
        : start
    })
  )
}

/** `facts` from paneStartFactsOf laid over the layout; the same layout when all are null. */
export function withPaneStartFacts(
  layout: PublishedWorkspaceLayout,
  facts: (PaneLaidFact | null)[]
): PublishedWorkspaceLayout {
  if (facts.every((fact) => fact === null)) {
    return layout
  }
  let index = 0
  return {
    ...layout,
    tabs: layout.tabs.map((tab) =>
      tab.terminal
        ? {
            ...tab,
            terminal: {
              ...tab.terminal,
              panes: tab.terminal.panes.map((pane) => {
                const fact = facts[index++]
                return fact
                  ? {
                      ...pane,
                      ...(fact.status ? { status: fact.status } : {}),
                      ...(fact.reason ? { statusReason: fact.reason } : {}),
                      ...(fact.resumeOutcome ? { resumeOutcome: fact.resumeOutcome } : {}),
                      ...(fact.launchStatus ? { launchStatus: fact.launchStatus } : {})
                    }
                  : pane
              })
            }
          }
        : tab
    )
  }
}

/** Held only while a newer build's service still runs and the pane keeps the terminal it was held on. */
export function isPaneStartHeld(
  statuses: PaneStartStatuses | null,
  paneKey: string,
  boundPtyId: string | undefined,
  newerDaemonHolding: boolean
): boolean {
  return newerDaemonHolding && statuses?.peekBoundTo(paneKey, boundPtyId)?.status === 'held'
}

/** A start that threw: held when a newer build's terminal service may still run it, else failed. */
export function paneStartFailure(error: unknown): PaneStartFact {
  const reason = error instanceof Error ? error.message : String(error)
  return { status: reason === NEWER_DAEMON_HOLD_ERROR ? 'held' : 'failed', reason }
}
