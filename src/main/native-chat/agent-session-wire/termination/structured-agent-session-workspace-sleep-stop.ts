import { closeStructuredAgentSessionHandovers } from '../delivery/structured-agent-session-handing-over'
import {
  agentSessionLeaseIsReleased,
  agentSessionLeasePossiblyWriting,
  agentSessionOwnerObservationVerdict
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { startSpan } from '../../../observability/tracer'
import { releasedRelayExitCandidate } from '../../../runtime/agent-session/ownership/agent-session-released-relay-exit-transition'
import type { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionStopEnding } from './structured-agent-session-host-stop-event'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import { stopAgentSessionProviderRoot } from './structured-agent-session-provider-exit-proof'

export async function stopWorkspaceSleepChat(input: {
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'adapter' | 'logger' | 'observeRecordedRelayExit'
  >
  sessions: StructuredAgentSessionConversations
  stopAgent: (sessionId: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  sessionId: string
  workspaceId: string
  fence: number
  child: StructuredAgentSessionProviderChild | null | undefined
  owned: boolean
  now: () => number
}): Promise<boolean> {
  const { deps, sessions, sessionId, child } = input
  let ownedStopped = false
  let relayVerdict: 'gone' | 'kept' | 'unknown' | 'not-checked' = 'not-checked'
  try {
    const record = deps.store.requireWritableRecord(sessionId)
    if (child) {
      await input.stopAgent(sessionId, { cause: 'user-close' })
    } else if (input.owned) {
      const stopped = await stopAgentSessionProviderRoot(
        () => deps.adapter.releaseAcquisition?.({ sessionId }) ?? Promise.resolve(false)
      )
      ownedStopped = !!stopped
      const receipt = deps.adapter.stoppedAcquisition?.(sessionId)
      if (ownedStopped && receipt) {
        try {
          await deps.store.updateRecord(
            sessionId,
            {
              kind: 'acquisition-exit',
              receipt,
              fence: input.fence,
              now: input.now(),
              deathEvidenceKind: stopped === 'kill-delivered' ? stopped : undefined
            },
            () => {
              if (
                deps.adapter.stoppedAcquisition?.(sessionId) !== receipt ||
                sessions.get(sessionId)?.child
              ) {
                throw new Error('agent_session_ownership_unknown')
              }
            }
          )
          deps.adapter.acknowledgeSessionRelease?.(sessionId, receipt)
        } catch (error) {
          deps.logger.warn('saving failed acquisition exit evidence failed', {
            scope: 'workspace-chat-stop',
            sessionId,
            error
          })
        }
      }
    } else if (deps.observeRecordedRelayExit && record.lease.runtimeFence === input.fence) {
      const placement = releasedRelayExitCandidate(record)
      if (placement) {
        relayVerdict = 'unknown'
        relayVerdict = await deps.observeRecordedRelayExit(record)
        if (relayVerdict === 'gone') {
          await deps.store.updateRecord(
            sessionId,
            {
              kind: 'released-relay-exit-observed',
              fence: input.fence,
              placement,
              observedAt: input.now()
            },
            () => {
              if (sessions.get(sessionId)?.child || deps.adapter.hasOwnedAcquisition?.(sessionId)) {
                throw new Error('agent_session_ownership_unknown')
              }
            }
          )
        }
      }
    }
  } catch (error) {
    deps.logger.warn('workspace chat stop was not proven', {
      scope: 'workspace-chat-stop',
      sessionId,
      error
    })
  }
  const ended = sessions.get(sessionId)?.lastEndedChild
  const after = deps.store.getRecord(sessionId)
  const childStopped =
    !!child &&
    !sessions.get(sessionId)?.child &&
    ended?.rootGone === true &&
    sameProviderChild(ended, child)
  const alreadyStopped =
    after?.lease.runtimeFence === input.fence && workspaceSleepChatAtRest(deps, sessions, sessionId)
  const stopped = childStopped || ownedStopped || alreadyStopped
  if (!stopped) {
    startSpan('workspace.sleep.chat-stop-unverifiable', {
      attributes: {
        sessionId,
        workspaceId: input.workspaceId,
        leaseVerdict: after ? agentSessionOwnerObservationVerdict(after.lease) : 'missing',
        relayVerdict,
        placementKind: after ? (agentSessionRunPlacement(after)?.kind ?? 'none') : 'none'
      }
    }).end()
  }
  return stopped
}

/** Release alone cannot prove a restarted root stopped; require exit evidence or a never-acquired
 *  lease, which covers an adopted conversation no agent has run for yet. */
function workspaceSleepChatAtRest(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'adapter'>,
  sessions: StructuredAgentSessionConversations,
  sessionId: string
): boolean {
  const record = deps.store.getRecord(sessionId)
  return (
    !!record &&
    agentSessionLeaseIsReleased(record.lease) &&
    !agentSessionLeasePossiblyWriting(record.lease) &&
    !sessions.get(sessionId)?.child &&
    deps.adapter.hasOwnedAcquisition?.(sessionId) !== true
  )
}

export type WorkspaceSleepCloseResult = {
  fence: number
  stopped: boolean
  admittedSends: number
}

/** Abort registered starts, then await them outside the lane their final commits need. */
export function workspaceSleepStartAborts(
  runtimeState: () => Pick<
    StructuredAgentSessionHostRuntimeState,
    'startFlights' | 'acquireAborts'
  >,
  sessionId: string
) {
  const aborted: Promise<unknown>[] = []
  const abort = (): void => {
    const flight = runtimeState().startFlights.get(sessionId)
    if (flight) {
      aborted.push(flight.outcome)
    }
    runtimeState().acquireAborts.abort(sessionId, 'closed while starting')
  }
  return {
    abort,
    /** Before the lane: end handovers and starts, so the lane's stop is not queued behind them. */
    cut: (
      journal: Parameters<typeof closeStructuredAgentSessionHandovers>[0] | undefined
    ): void => {
      if (journal) {
        closeStructuredAgentSessionHandovers(journal)
      }
      abort()
    },
    settle: (
      input: Pick<Parameters<typeof stopWorkspaceSleepChat>[0], 'deps' | 'sessions' | 'sessionId'>,
      result: WorkspaceSleepCloseResult | null
    ) =>
      settleWorkspaceSleepAbortedStarts(input, result, aborted, () =>
        runtimeState().startFlights.has(sessionId)
      )
  }
}

/** Count an aborted start only after it settles with no newer start or remaining work. */
async function settleWorkspaceSleepAbortedStarts(
  input: Pick<Parameters<typeof stopWorkspaceSleepChat>[0], 'deps' | 'sessions' | 'sessionId'>,
  result: WorkspaceSleepCloseResult | null,
  abortedStarts: readonly Promise<unknown>[],
  startRunning: () => boolean
): Promise<WorkspaceSleepCloseResult | null> {
  await Promise.allSettled(abortedStarts)
  if (!result || result.stopped || abortedStarts.length === 0 || startRunning()) {
    return result
  }
  const { deps, sessions, sessionId } = input
  return workspaceSleepChatAtRest(deps, sessions, sessionId)
    ? {
        ...result,
        fence: deps.store.getRecord(sessionId)?.lease.runtimeFence ?? result.fence,
        stopped: true
      }
    : result
}
