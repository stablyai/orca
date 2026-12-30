// Start facts are live-only and expire on a new binding; failures persist until another start unless a later bind supersedes them.

import { parseTerminalSpawnDeferral } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { NEWER_DAEMON_HOLD_ERROR } from '#shared/terminal/daemon/newer-daemon-hold'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  PaneLaunchStatus,
  PaneResumeOutcome,
  PaneStartStatus,
  PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { errorMessage } from '#shared/errors/error-message'
import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import type { StartedPty } from '../recovery/restored-pane-start'
import { bindingOf, PaneLiveFacts, type AwaitedBind } from './pane-live-facts'

export type PaneStartFact = {
  status: PaneStartStatus
  reason?: string
  exitCode?: number
  /** Main's memory only: repeats a first start an unreadable account refused, which no record holds. */
  again?: (worktreeId: string) => Promise<StartedPty>
  /** The typed error said an account was unreadable: `again` stays. */
  unreadable?: true
}

/** A pane's start status, given the pane's current binding (`bindingOf`). */
export type PaneStartFactOf = (paneKey: string, binding: string) => PaneStartFact | null

export class PaneStartStatuses extends PaneLiveFacts<PaneStartFact> {
  /** Only a start an unreadable account refused stays repeatable, through each repeat of it. */
  override set(
    paneKey: string,
    { again, unreadable, ...fact }: PaneStartFact,
    awaits?: AwaitedBind
  ): void {
    const kept =
      fact.status === 'starting' || unreadable ? (again ?? this.peek(paneKey)?.again) : undefined
    super.set(paneKey, kept ? { ...fact, again: kept } : fact, awaits)
  }
}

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

/** A pane's resume outcome, given the pane's current binding (`bindingOf`). */
export type PaneResumeOutcomeOf = (paneKey: string, binding: string) => PaneResumeOutcome | null

/** A pane's live start facts as laid over its published copy: its start status, resume outcome or both. */
export type PaneLaidFact = Partial<PaneStartFact> & {
  resumeOutcome?: PaneResumeOutcome
  launchStatus?: PaneLaunchStatus
}

/** Where a pane's live start facts come from. */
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
                      ...(fact.exitCode !== undefined ? { exitCode: fact.exitCode } : {}),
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
  statuses: PaneStartStatuses,
  paneKey: string,
  boundPtyId: string | undefined,
  newerDaemonHolding: boolean
): boolean {
  return newerDaemonHolding && statuses.peekBoundTo(paneKey, boundPtyId)?.status === 'held'
}

/** A start that threw: held when a newer build's terminal service may still run it, asleep when the
 *  host put off an automatic one, else failed. */
export function paneStartFailure(error: unknown, automatic = false): PaneStartFact {
  const reason = errorMessage(error)
  if (automatic && parseTerminalSpawnDeferral(reason)) {
    return { status: 'sleeping', reason }
  }
  return {
    status: reason === NEWER_DAEMON_HOLD_ERROR ? 'held' : 'failed',
    reason,
    ...(error instanceof DataAccountError && error.reason === 'unreadable'
      ? { unreadable: true }
      : {})
  }
}
