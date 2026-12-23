// Start facts are live-only and expire on a new binding; failures persist until another start unless a later bind supersedes them.

import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  PaneLaunchStatus,
  PaneResumeOutcome,
  PaneStartStatus,
  PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { bindingOf, PaneLiveFacts } from './pane-live-facts'

export type PaneStartFact = { status: PaneStartStatus; reason?: string; exitCode?: number }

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

/** Marks a main-retained exited pane scoped to its dead binding so Restart/rebind automatically clears it. */
export function markPaneExited(
  statuses: PaneStartStatuses | null | undefined,
  paneKey: string,
  exitCode: number,
  ptyId: string
): void {
  statuses?.set(paneKey, { status: 'exited', exitCode }, { ptyId })
}

/** Clears a stale sleeping status without disturbing active starts, holds or failures. */
export function clearPaneSleeping(
  statuses: PaneStartStatuses | null | undefined,
  paneKey: string
): void {
  if (statuses?.peek(paneKey)?.status === 'sleeping') {
    statuses.clear(paneKey)
  }
}

/** Clears stale sleeping statuses for panes currently bound to a terminal that just became live. */
export function clearSleepingPanesForLivePty(
  statuses: PaneStartStatuses | null | undefined,
  ptyId: string,
  store:
    | {
        getWorkspaceSessionHostIds?: () => readonly string[]
        getWorkspaceSession?: (hostId?: string) => {
          terminalLayoutsByTabId?: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
        }
      }
    | null
    | undefined,
  defaultHostId: string
): void {
  if (!statuses || statuses.size === 0 || !store?.getWorkspaceSession) {
    return
  }
  const sleepingKeys: string[] = []
  for (const [paneKey, fact] of statuses.entries()) {
    if (fact.status === 'sleeping') {
      sleepingKeys.push(paneKey)
    }
  }
  if (sleepingKeys.length === 0) {
    return
  }
  const hostIds = store.getWorkspaceSessionHostIds?.() ?? [defaultHostId]
  for (const paneKey of sleepingKeys) {
    const parsed = parsePaneKey(paneKey)
    if (!parsed) {
      continue
    }
    for (const hostId of hostIds) {
      if (
        store.getWorkspaceSession(hostId)?.terminalLayoutsByTabId?.[parsed.tabId]?.ptyIdsByLeafId?.[
          parsed.leafId
        ] === ptyId
      ) {
        statuses.clear(paneKey)
        break
      }
    }
  }
}

/** Whether main's resume of a pane's agent came back, set with the terminal that start made. */
export class PaneResumeOutcomes extends PaneLiveFacts<PaneResumeOutcome> {}

/** The working status a window tab's agent launch starts with, set with the terminal it started. */
export class PaneLaunchStatuses extends PaneLiveFacts<PaneLaunchStatus> {}

/** Whether a main-started Windows Codex restart stayed on the pane's old account, published with its terminal. */
export class PaneCodexRestartKeptOldAccounts extends PaneLiveFacts<true> {}

/** A pane's resume outcome (layout-owner build), given the pane's current binding (`bindingOf`). */
export type PaneResumeOutcomeOf = (paneKey: string, binding: string) => PaneResumeOutcome | null

/** A pane's live start facts as laid over its published copy: its start status, resume outcome or both. */
export type PaneLaidFact = Partial<PaneStartFact> & {
  resumeOutcome?: PaneResumeOutcome
  launchStatus?: PaneLaunchStatus
  codexRestartKeptOldAccount?: true
}

/** Where a pane's live start facts come from (layout-owner build). */
export type PaneFactSources = {
  paneStartFact?: PaneStartFactOf
  paneResumeOutcome?: PaneResumeOutcomeOf
  paneLaunchStatus?: (paneKey: string, binding: string) => PaneLaunchStatus | null
  paneCodexRestartKeptOldAccount?: (paneKey: string, binding: string) => true | null
}

/** Each pane's start status and resume outcome, in tab and pane order; null for a pane with neither. */
export function paneStartFactsOf(
  layout: PublishedWorkspaceLayout,
  {
    paneStartFact: statusOf,
    paneResumeOutcome: outcomeOf,
    paneLaunchStatus: launchStatusOf,
    paneCodexRestartKeptOldAccount: keptOldOf
  }: PaneFactSources
): (PaneLaidFact | null)[] {
  if (!statusOf && !outcomeOf && !launchStatusOf && !keptOldOf) {
    return []
  }
  return layout.tabs.flatMap((tab) =>
    (tab.terminal?.panes ?? []).map((pane) => {
      const paneKey = `${tab.entityId}:${pane.leafId}`
      const binding = bindingOf(pane)
      const start = statusOf?.(paneKey, binding) ?? null
      const resumeOutcome = outcomeOf?.(paneKey, binding) ?? null
      const launchStatus = launchStatusOf?.(paneKey, binding) ?? null
      const codexRestartKeptOldAccount = keptOldOf?.(paneKey, binding) ?? null
      return resumeOutcome || launchStatus || codexRestartKeptOldAccount
        ? {
            ...start,
            ...(resumeOutcome ? { resumeOutcome } : {}),
            ...(launchStatus ? { launchStatus } : {}),
            ...(codexRestartKeptOldAccount ? { codexRestartKeptOldAccount: true as const } : {})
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
                      ...(fact.exitCode !== undefined ? { exitCode: fact.exitCode } : {}),
                      ...(fact.resumeOutcome ? { resumeOutcome: fact.resumeOutcome } : {}),
                      ...(fact.launchStatus ? { launchStatus: fact.launchStatus } : {}),
                      ...(fact.codexRestartKeptOldAccount
                        ? { codexRestartKeptOldAccount: true as const }
                        : {})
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
  statuses: PaneStartStatuses,
  paneKey: string,
  boundPtyId: string | undefined,
  newerDaemonHolding: boolean
): boolean {
  return newerDaemonHolding && statuses.peekBoundTo(paneKey, boundPtyId)?.status === 'held'
}

/** A start that threw: held when a newer build's terminal service may still run it, else failed. */
export function paneStartFailure(error: unknown): PaneStartFact {
  const reason = error instanceof Error ? error.message : String(error)
  return { status: reason === NEWER_DAEMON_HOLD_ERROR ? 'held' : 'failed', reason }
}
