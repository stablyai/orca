import { listWorkerRestartOffers } from '../../db/worker-dispatch/worker-restart-resume'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  StructuredAgentSessionLaunchContinuation,
  StructuredAgentSessionLaunchContinuationOnce
} from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { chatWorkerRunLiveness } from './chat-worker-runtime-events'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionRestartResume } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import { dedupeInFlightRun } from '../../../concurrency/in-flight-run-dedupe'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import { clearedInto } from '../../addressing/session-lineage/structured-session-lineage'
import type { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'
import {
  reportDismissedCutWorkers,
  reportWorkerStopsAcrossRestart
} from './restart-worker-stop-report'
import { reconsiderRestAfterWait } from './worker-presence-report'
import type { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'
import type { TerminalWorkerRestartResume } from '../restart-resume/terminal-worker-restart-resume'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type RestartWorkerStopReporterHost = {
  launch: StructuredAgentSessionLaunchContinuationOnce
  messageWaiters: Pick<RuntimeMessageWaiters, 'onWaitEnded'>
  reportDeps: WorkerTurnStopReportDeps
  getDb(): OrchestrationDb | null
  getRestartResume(): Pick<TerminalWorkerRestartResume, 'settleStartup' | 'isResumingThisStart'>
  getTurnStops(): Pick<TerminalWorkerTurnStops, 'reportRestingPane' | 'backgroundWaits'>
  reportUnconfirmedStart(dispatchId: string): Promise<void>
  notifyOffersChanged(): void
}

/** Tells coordinators which of their workers stopped while Orca was down. */
export class RestartWorkerStopReporter {
  private firstReport: Promise<void> | null = null
  private readonly dismissalWatched = new WeakSet<object>()

  constructor(private readonly host: RestartWorkerStopReporterHost) {}

  /** Once per start, after restored terminal authority: tell coordinators about workers that
   *  stopped while Orca was down, or that this start did not continue. */
  reportOnce(): Promise<void> {
    // Restored terminals are placed: workers held for a restart resume reopen now.
    this.host.getRestartResume().settleStartup()
    // Workers still offered from before this start are shown with the cut chats, as their offers are.
    try {
      const db = this.host.getDb()
      if (db && listWorkerRestartOffers(db).length > 0) {
        this.host.notifyOffersChanged()
      }
    } catch (error) {
      console.warn('[orchestration] reading offered terminal workers failed', error)
    }
    if (this.firstReport === null) {
      // A restoration retried after a failure passes over what it continued and left, again.
      this.host.launch.onRetried((settled) => void this.report(Promise.resolve(settled)))
      this.host.messageWaiters.onWaitEnded((mailbox, notifiedWithoutCheck) => {
        const { reportDeps } = this.host
        const held = reportDeps.redirectedMailWaits?.release(mailbox) ?? []
        if (notifiedWithoutCheck) {
          return
        }
        for (const resting of [mailbox, ...held]) {
          reconsiderRestAfterWait(resting, reportDeps)
        }
      })
    }
    this.firstReport ??= this.report(this.host.launch.done)
    return this.firstReport
  }

  private async report(launch: Promise<StructuredAgentSessionLaunchContinuation>): Promise<void> {
    try {
      // Continued chats are working again, and replayed hooks have been probed once.
      const { cutByLastRun, automatic, goneCut } = await launch
      const host = getStructuredAgentSessionHost()
      if (host && !this.dismissalWatched.has(host)) {
        this.dismissalWatched.add(host)
        host.restartResume.onDismissed((dismissed) => {
          const db = this.host.getDb()
          if (db) {
            reportDismissedCutWorkers(
              {
                db,
                reportDeps: this.host.reportDeps,
                lastOutput: (sessionId) => host.readStatusSummary(sessionId)?.lastAssistantMessage
              },
              dismissed
            )
          }
        })
      }
      await agentHookServer.whenRestoredOwnersChecked()
      const db = this.host.getDb()
      if (!db) {
        return
      }
      const lineageRoot = createChatOrcaSessionIdResolver()
      const offerReads = new Map<
        string,
        ReturnType<StructuredAgentSessionRestartResume['offeredCuts']>
      >()
      await reportWorkerStopsAcrossRestart({
        db,
        reportDeps: this.host.reportDeps,
        reportRestingPane: (paneKey) => this.host.getTurnStops().reportRestingPane(paneKey),
        reportUnconfirmedStart: (dispatchId) => this.host.reportUnconfirmedStart(dispatchId),
        armBackgroundWait: (dispatchId) =>
          this.host.getTurnStops().backgroundWaits.arm(
            db,
            dispatchId,
            host
              ? async (sessionId) => {
                  // An ended reattach may itself create an offer.
                  await goneCut
                  const fence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence
                  const verdict = await chatWorkerRunLiveness(sessionId, true)
                  if (verdict !== 'exited') {
                    return verdict
                  }
                  // Agents proven gone together share one read.
                  const offers = await dedupeInFlightRun(offerReads, 'offers', () =>
                    host.restartResume.offeredCuts()
                  )
                  const current = host.deps.store.getConversation(sessionId)
                  return !current ||
                    clearedInto(current) ||
                    [...offers.keys()].some((id) => lineageRoot(id) === lineageRoot(sessionId)) ||
                    this.host.getRestartResume().isResumingThisStart(dispatchId) ||
                    host.agentRunning(sessionId) ||
                    current.currentFence !== fence
                    ? 'unverifiable'
                    : verdict
                }
              : undefined
          ),
        armUsageLimitStall: this.host.reportDeps.usageLimitStall?.arm,
        armUsageLimitStallsLater: this.host.reportDeps.usageLimitStall?.rescanLater,
        resuming: (dispatchId) => this.host.getRestartResume().isResumingThisStart(dispatchId),
        chats: host
          ? {
              // With the setting off a cut waits for its person; only a dismissal tells a coordinator.
              cutByLastRun: automatic ? cutByLastRun : new Set(),
              lineageRoot,
              open: (sessionId) => host.revealSession(sessionId).catch(() => null),
              lastOutput: (sessionId) => host.readStatusSummary(sessionId)?.lastAssistantMessage,
              offeredCuts: () => host.restartResume.offeredCuts(),
              cutOf: (sessionId, offered) => host.restartResume.cutOf(sessionId, offered)
            }
          : null
      })
    } catch (error: unknown) {
      console.warn('[orchestration] reporting workers stopped across a restart failed', error)
    }
  }
}
