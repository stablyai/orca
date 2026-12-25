import { classifyJournalOpenFailure } from '../../agent-session-journal/replay/journal-open-failure'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { StructuredAgentSessionLifecycleEvent } from '../providers/structured-agent-session-adapter'
import type { JournalWriterSettled } from '../../agent-session-journal/journal-sql-failure'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import {
  structuredAgentSessionHandingOver,
  finalizingStructuredAgentSessionInput
} from '../delivery/structured-agent-session-handing-over'
import { structuredAgentSessionUnrunContext } from '../operations/structured-agent-session-unrun-context'
import { stopAgentSessionProviderRoot } from './structured-agent-session-provider-exit-proof'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionSinkBarrier } from '../journal-ingress/structured-agent-session-event-sink'
import { settleStructuredAgentSessionOptionsReported } from '../startup/structured-agent-session-provider-started'
import {
  endExitedStructuredAgentSessionChildUnderSerialize,
  settleStructuredAgentSessionChildExit,
  type StructuredAgentSessionChildExitContext,
  type StructuredAgentSessionGenerationEnded
} from './structured-agent-session-child-exit'
import type { StructuredAgentSessionChildExit } from './structured-agent-session-child-exit-record'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import {
  openStructuredAgentSessionProviderChild,
  type StructuredAgentSessionFailStartingChild
} from '../startup/structured-agent-session-provider-open'

export class StructuredAgentSessionEventRecovery {
  private readonly sinkFailures = new Set<string>()

  constructor(
    private readonly context: {
      deps: StructuredAgentSessionHostDeps
      store: StructuredAgentSessionHostDeps['store']
      sessions: Map<string, StructuredAgentSessionHostSession>
      flushLifecycle: (sessionId: string) => Promise<StructuredAgentSessionSinkBarrier>
      publishStatus?: (sessionId: string) => void
      generationEnded: StructuredAgentSessionGenerationEnded
      serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
      now: () => number
      runtimeState: StructuredAgentSessionHostRuntimeState
      wakeDelivery: (sessionId: string) => Promise<void>
      failStartingChild: StructuredAgentSessionFailStartingChild
      trackOpen: <T>(open: Promise<T>) => Promise<T>
    }
  ) {}

  openProviderChild = (
    sessionId: string,
    child: StructuredAgentSessionProviderChildIdentity
  ): void => {
    void this.context.trackOpen(
      openStructuredAgentSessionProviderChild(this.context, sessionId, child)
    )
  }

  private get exitContext(): StructuredAgentSessionChildExitContext {
    const { deps, runtimeState } = this.context
    return {
      ...this.context,
      logger: deps.logger,
      unrunContext: (id) =>
        structuredAgentSessionUnrunContext(
          {
            deps,
            deliveryOrder: runtimeState.deliveryOrder,
            serialize: this.context.serialize
          },
          id
        ),
      providerDisconnected: (id) => deps.turnContext?.providerDisconnected?.(id),
      startupAttempts: runtimeState.startupAttempts,
      startFlights: runtimeState.startFlights,
      holdUnrunSends: async (sessionId, fence, cause) => {
        const journal = this.context.sessions.get(sessionId)?.journal
        if (journal) {
          const commit = await journal.write({
            kind: 'hold-unsent',
            fence,
            hold: { cause },
            unrun: {
              except: [...structuredAgentSessionHandingOver(journal).keys()].filter((id) =>
                finalizingStructuredAgentSessionInput(journal, id)
              )
            }
          })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns a settled sequence or serialized writer failure.
          const result = commit.value as JournalWriterSettled<number | null>
          if ('failure' in result) {
            throw restoreJournalSqlFailure(result.failure)
          }
        }
      },
      route: {
        runtimeState,
        acknowledgeRelease: (sessionId) => deps.adapter.acknowledgeSessionRelease?.(sessionId)
      },
      abortBound: (sessionId, failure) => runtimeState.acquireAborts.abortBound(sessionId, failure),
      ...(deps.onChildEnded ? { onChildEnded: deps.onChildEnded } : {}),
      ...(deps.onWorkspaceChildExit ? { onWorkspaceChildExit: deps.onWorkspaceChildExit } : {})
    }
  }

  endExitedChildUnderSerialize = (
    sessionId: string,
    child: StructuredAgentSessionProviderChild,
    exit: StructuredAgentSessionChildExit
  ): Promise<void> =>
    endExitedStructuredAgentSessionChildUnderSerialize(this.exitContext, sessionId, child, exit)

  recoverAfterSinkFailure(sessionId: string, error: unknown): void {
    const child = this.context.sessions.get(sessionId)?.child
    const heldAtFailure = new Set(child?.heldSends?.())
    if (!child || this.sinkFailures.has(sessionId)) {
      return
    }
    this.sinkFailures.add(sessionId)
    void this.context
      .serialize(sessionId, async () => {
        const stop =
          this.context.deps.adapter.forceCloseSession ?? this.context.deps.adapter.closeSession
        const session = this.context.sessions.get(sessionId)
        if (!session || session.child !== child) {
          return
        }
        // An agent that already exited, or was being closed on request, did not stop for the disk.
        const observed = child.exitObservation?.()
        const endedOtherwise =
          observed?.rootExited ||
          observed?.observedAt !== undefined ||
          (child.close !== undefined && child.close.failure?.kind !== 'hostDiskFull')
        const failure = agentSessionFailureFact(
          !endedOtherwise && classifyJournalOpenFailure(error) === 'journalStorageFull'
            ? 'hostDiskFull'
            : 'hostFault'
        )
        const reason = `journal sink failure: ${errorMessage(error)}`
        child.close = {
          ...(child.close ?? {
            cause: 'host-stop',
            recorded: Promise.resolve(null),
            requestedAt: session.journal.cursor()
          }),
          reason,
          failure
        }
        session.workChanged?.()
        let observedOutcomeLost = Boolean(child.outcomeLost)
        const stopped =
          stop &&
          (await stopAgentSessionProviderRoot(() =>
            stop(sessionId, (evidence) => {
              if (evidence?.outcomeLost) {
                observedOutcomeLost = true
              }
            })
          ))
        if (!stopped) {
          return
        }
        // End in this step so later close reports cannot misclassify journal-failure shutdown as quiet rest.
        await this.endExitedChildUnderSerialize(sessionId, child, {
          expected: false,
          ...(stopped === 'kill-delivered' ? { deathEvidenceKind: stopped } : {}),
          ...(observedOutcomeLost || child.outcomeLost ? { outcomeLost: true as const } : {}),
          heldSends: heldAtFailure,
          reason,
          failure
        })
      })
      .catch((error: unknown) =>
        this.context.deps.logger.warn(
          'stopping a provider after its journal failed did not finish',
          {
            scope: 'sink-failure-recovery',
            sessionId,
            error
          }
        )
      )
      .finally(() => this.sinkFailures.delete(sessionId))
  }

  /** Mark outcomeLost synchronously before async recoveryChain queuing so concurrent closes see it. */
  noteLost(event: StructuredAgentSessionLifecycleEvent): void {
    if (event.type !== 'ended' || !event.outcomeLost) {
      return
    }
    const child = this.context.sessions.get(event.sessionId)?.child
    if (child && child.fence === event.fence && child.generation === event.acquisitionGeneration) {
      child.outcomeLost = true
      return
    }
    this.context.runtimeState?.startFlights.noteLost(
      event.sessionId,
      event.fence,
      event.acquisitionGeneration
    )
  }

  /** Settle/report exits without automatic restart; next-send delivery owns queued work and startup. */
  async handle(event: StructuredAgentSessionLifecycleEvent): Promise<void> {
    if (event.type === 'retiring') {
      const session = this.context.sessions.get(event.sessionId)
      const child = session?.child
      if (
        session &&
        child &&
        child.fence === event.fence &&
        child.generation === event.acquisitionGeneration &&
        !child.close
      ) {
        const stopped = await session.journal.stopMarks.personStopDecides(
          (await session.journal.reads.runningTurn())?.turnId ?? null,
          event.observedAt
        )
        // Input joins the existing proof barrier; this records neither Stop nor root death.
        child.close = {
          cause: stopped ? 'user-stop' : 'host-stop',
          reason: stopped ? null : event.reason,
          ...(stopped ? {} : { failure: event.failure }),
          recorded: Promise.resolve(null),
          requestedAt: session.journal.cursor()
        }
        session.workChanged?.()
      }
      return
    }
    if (event.type === 'options-reported') {
      return settleStructuredAgentSessionOptionsReported(this.context, event)
    }
    this.noteLost(event)
    await settleStructuredAgentSessionChildExit(this.exitContext, event)
  }
}
