import {
  PaneStartStatuses,
  PaneLaunchStatuses,
  PaneResumeOutcomes,
  paneStartFailure,
  isPaneStartHeld,
  markPaneExited,
  markPaneSleeping,
  clearPaneSleeping,
  clearSleepingPanesForLivePty,
  type PaneFactSources
} from './pane-start-statuses'
import { isHoldingForNewerProtocolDaemon } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { PaneStartArgsOf } from '../launch/runtime-pane-admission'

/** What main's starts say about each pane until it binds: starting, failed, exited or asleep, its launch status, and whether it resumed its agent. */
export class PaneStartFacts {
  /** Main's starts into panes it already holds, published until each binds. */
  readonly startStatuses: PaneStartStatuses

  /** The working status a window tab's launch starts with, while its terminal stays bound. */
  readonly launchStatuses: PaneLaunchStatuses

  /** Whether main's start of a pane resumed its agent, published while it stays bound. */
  readonly resumeOutcomes: PaneResumeOutcomes

  constructor(onChanged: (paneKey: string) => void) {
    this.startStatuses = new PaneStartStatuses(onChanged)
    this.launchStatuses = new PaneLaunchStatuses(onChanged)
    this.resumeOutcomes = new PaneResumeOutcomes(onChanged)
  }

  moveLaunchFacts(from: string, to: string, ptyId: string | null): void {
    this.launchStatuses.move(from, to, ptyId)
    this.resumeOutcomes.move(from, to, ptyId)
    if (this.startStatuses.peek(from)?.status === 'exited') {
      this.startStatuses.move(from, to, ptyId)
    }
  }

  /** Their panes are gone for good; a closed pane binds no terminal that would end these facts. */
  forget(paneKeys: readonly string[] = []): void {
    for (const paneKey of paneKeys) {
      this.startStatuses.clear(paneKey)
      this.launchStatuses.clear(paneKey)
      this.resumeOutcomes.clear(paneKey)
    }
  }

  forgetListed(list: Pick<RuntimeMobileSessionTabsSnapshot, 'tabs'> | undefined): void {
    this.forget(
      list?.tabs.flatMap((row) =>
        row.type === 'terminal' ? [`${row.parentTabId}:${row.leafId}`] : []
      )
    )
  }

  /** The live start facts main lays over each published pane. */
  sources(): PaneFactSources {
    return {
      paneStartFact: (paneKey, binding) => this.startStatuses.get(paneKey, binding),
      paneResumeOutcome: (paneKey, binding) => this.resumeOutcomes.get(paneKey, binding),
      paneLaunchStatus: (paneKey, binding) => this.launchStatuses.get(paneKey, binding)
    }
  }

  /** Publishes a restored pane's start: starting, clear, or how it failed. */
  showRestored(
    paneKey: string,
    start: 'starting' | 'clear' | { failed: unknown; automatic?: boolean }
  ): void {
    if (start === 'clear') {
      this.startStatuses.clear(paneKey)
      return
    }
    this.startStatuses.set(
      paneKey,
      start === 'starting'
        ? { status: 'starting' }
        : paneStartFailure(start.failed, start.automatic)
    )
  }

  /** Drops a `starting` status no bind or failure replaced. */
  endStarting(paneKey: string): void {
    if (this.startStatuses.peek(paneKey)?.status === 'starting') {
      this.startStatuses.clear(paneKey)
    }
  }

  /** Whether the pane is held on `boundPtyId`. */
  isHeld(paneKey: string, boundPtyId: string | undefined): boolean {
    return isPaneStartHeld(
      this.startStatuses,
      paneKey,
      boundPtyId,
      isHoldingForNewerProtocolDaemon()
    )
  }

  isExited(paneKey: string, boundPtyId: string | undefined): boolean {
    return this.startStatuses.peekBoundTo(paneKey, boundPtyId)?.status === 'exited'
  }

  noteExited(paneKey: string, exitCode: number, ptyId: string): void {
    markPaneExited(this.startStatuses, paneKey, exitCode, ptyId)
  }

  noteSleeping(paneKey: string): void {
    markPaneSleeping(this.startStatuses, paneKey)
  }

  clearSleeping(paneKey: string): void {
    clearPaneSleeping(this.startStatuses, paneKey)
  }

  /** A terminal came back: no pane bound to it still sleeps. */
  clearSleepingBoundTo(ptyId: string, store: RuntimeStore | null): void {
    clearSleepingPanesForLivePty(this.startStatuses, ptyId, store, LOCAL_EXECUTION_HOST_ID)
  }

  /** Where a spawn publishes how its pane's start went. */
  readonly spawnArgs: PaneStartArgsOf = (opts) => ({
    startStatus: {
      sink: this.startStatuses,
      keepOnFailure: opts.keepPaneOnStartFailure === true,
      ...(opts.startFailureShown ? { failureShown: opts.startFailureShown } : {}),
      resumeOutcomes: this.resumeOutcomes,
      resumesSleepingRecord: opts.resumesSleepingRecord === true
    }
  })
}
