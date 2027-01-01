import {
  admitClosingStructuredAgentSession,
  type StructuredAgentSessionCloseWork,
  type StructuredAgentSessionHostCloseOptions
} from './structured-agent-session-close-work'
import {
  createStructuredAgentSessionStopStartingChild,
  cutClosingStructuredAgentSession,
  type StructuredAgentSessionConversationLifetimeHost
} from './structured-agent-session-conversation-lifetime-host'
import type { AgentSessionStartFailure } from '../startup/structured-agent-session-start-failure'
// Open conversations at rest; never start agents for reads. Acquire serialization once because the queue is nonreentrant.

import {
  AgentSessionRefusalError,
  agentSessionRefusalError
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { createJournalOpenReadRefusals } from '../../agent-session-journal/replay/journal-open-failure'
import { releaseLeaseOfEndedStructuredAgentSessionChild } from './structured-agent-session-child-close'
import {
  beginFinalizedStructuredAgentSessionClose,
  holdClosedStructuredAgentSessionSends,
  closeStructuredAgentSessionConversationUnderSerialize,
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause
} from './structured-agent-session-host-lifetime'

import {
  drainStructuredAgentSessionProviderEvidence,
  type StructuredAgentSessionStopEnding
} from './structured-agent-session-host-stop-event'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionIdleSweep } from './structured-agent-session-idle-sweep'
import { AGENT_SESSION_NOT_ATTACHED } from '../operations/structured-agent-session-mutation-refusals'
import { deferredStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { stopClosedChat } from './structured-agent-session-closed-chat-stop'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { confirmStructuredAgentSessionIdle } from './structured-agent-session-detached-jobs'
import {
  stopWorkspaceSleepChat,
  workspaceSleepStartAborts,
  type WorkspaceSleepCloseResult
} from './structured-agent-session-workspace-sleep-stop'
import type { StructuredAgentSessionExpiredStartup } from '../startup/structured-agent-session-startup-tracking'
import { recordStructuredAgentSessionOpenFailure } from '../startup/structured-agent-session-start-failure-row'
import { openFailureCause } from '../startup/structured-agent-session-failure-text'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'

export function createStructuredAgentSessionConversationLifetime(
  host: StructuredAgentSessionConversationLifetimeHost
) {
  const shutdown = new AbortController()
  const { sessions, serialize } = host
  const deps = () => host.context().deps
  const readRefusals = createJournalOpenReadRefusals(
    deferredStructuredAgentSessionLogger(() => deps().logger)
  )
  const stopAgent = (sessionId: string, ending: StructuredAgentSessionStopEnding) =>
    stopStructuredAgentSessionAgentUnderSerialize(host.context(), sessionId, ending)

  const closeConversation = async (sessionId: string, atRest = false): Promise<boolean> => {
    // Retain first-hand exit proof until durable lease release succeeds.
    if (await releaseLeaseOfEndedStructuredAgentSessionChild(host.context(), sessionId)) {
      return false
    }
    return closeStructuredAgentSessionConversationUnderSerialize(
      {
        sessions,
        closeStatus: (id) => {
          const tabs = deps().store.getVisibleSessionTabIndex()
          // Legacy stores cannot enumerate tabs; retain the row until restart.
          host.closeStatus(id, { listed: !tabs.present || tabs.sessionIds.includes(id) })
        }
      },
      sessionId,
      atRest
    )
  }

  const closeContext = { sessions, serialize, closeConversation, deps }

  const holdStopClose = async <T>(
    sessionId: string,
    stop: () => Promise<T>,
    onCloseError?: (error: unknown) => void
  ): Promise<T> => {
    const session = sessions.get(sessionId)
    const finishClose = beginFinalizedStructuredAgentSessionClose(closeContext, sessionId, session)
    if (session) {
      // Settle and pause before Stop so closed work cannot deliver automatically even if the handle stays open.
      await holdClosedStructuredAgentSessionSends(deps(), sessionId, session.journal, {
        mark: 'always'
      })
    }
    const result = await stop()
    if (result === 'reopened') {
      return result
    }
    finishClose?.()
    try {
      await closeConversation(sessionId)
    } catch (error) {
      if (!onCloseError) {
        throw error
      }
      onCloseError(error)
    }
    return result
  }

  const closeForWorkspaceSleep = async (
    sessionId: string,
    workspaceId: string,
    executionHostId: ExecutionHostId,
    // An automatic release's last word, judged in the session lane as its close is; refusal throws.
    admit?: (work: StructuredAgentSessionCloseWork) => boolean
  ): Promise<WorkspaceSleepCloseResult | null> => {
    const matches = (): boolean => {
      const location = deps().store.getConversation(sessionId)?.location
      return location?.workspaceId === workspaceId && location.executionHostId === executionHostId
    }
    const starts = workspaceSleepStartAborts(() => host.context().runtimeState, sessionId)
    // Pending creates have no record yet; their queued close waits for founding.
    if (!admit && matches() && deps().store.getRecord(sessionId)) {
      starts.cut(sessions.get(sessionId)?.journal)
    }
    const closed = serialize(sessionId, async () => {
      if (!matches()) {
        return null
      }
      // Sleep keeps the restart offer, so an open one does not refuse it.
      await (admit && admitClosingStructuredAgentSession(host, sessionId, admit))
      readRefusals.forget(sessionId)
      const record = deps().store.getConversation(sessionId)
      if (!record) {
        return null
      }
      const fence = record.currentFence
      const admittedSends = deps().store.admittedSendCount(sessionId)
      if (deps().store.getRecord(sessionId)) {
        starts.abort()
      }
      const session = sessions.get(sessionId)
      const child = session?.child
      const owned = deps().adapter.hasOwnedAcquisition?.(sessionId) === true
      const stopped = await holdStopClose(
        sessionId,
        () =>
          stopWorkspaceSleepChat({
            deps: deps(),
            sessions,
            stopAgent,
            sessionId,
            fence,
            child,
            owned,
            now: () => host.context().now()
          }),
        (error) =>
          deps().logger.warn('closing a stopped workspace chat handle failed', {
            scope: 'workspace-chat-close',
            sessionId,
            error
          })
      )
      // Return the post-release fence for checks against a later restart.
      return {
        fence: deps().store.getConversation(sessionId)?.currentFence ?? fence,
        stopped,
        admittedSends
      }
    })
    return starts.settle({ deps: deps(), sessions, sessionId }, await closed)
  }

  const idleSweep = new StructuredAgentSessionIdleSweep({
    sessions,
    serialize,
    now: () => host.context().now(),
    isDisposed: () => shutdown.signal.aborted,
    deliveryActive: host.deliveryActive,
    childWorkOpen: host.childWorkOpen,
    viewed: host.viewed,
    store: {
      getConversation: (sessionId) => deps().store.getConversation(sessionId),
      replacedRuntime: (sessionId) => deps().store.replacedRuntime(sessionId)
    },
    hasOpenDispatch: (id, pastDecidedRests) => {
      const record = deps().store.getConversation(id)
      return (
        !!record &&
        !!deps().hasOpenDispatch?.(
          record,
          sessions.get(id)?.lastProviderTurnCommit,
          pastDecidedRests
        )
      )
    },
    providerHoldsDispatch: (id) => deps().adapter.holdsDispatch?.(id) === true,
    confirmIdle: (id, agentOnly) => confirmStructuredAgentSessionIdle(deps(), id, agentOnly),
    awaitsSchedule: (id, now, anyTime) =>
      deps().adapter.awaitsSchedule?.(id, now, anyTime) === true,
    reconcileStaleChildWork: (id) => deps().adapter.reconcileStaleChildWork?.(id) ?? false,
    drainProviderEvidence: (sessionId) =>
      drainStructuredAgentSessionProviderEvidence(host.context().runtimeState, sessionId),
    tellTurnEnd: host.tellTurnEnd,
    // Host eviction is reportable interruption, not personal cancellation.
    stopAgent: (sessionId, evictedBy, onlyIf) =>
      stopAgent(sessionId, { cause: 'evict', evictedBy, resting: true, onlyIf }),
    // Word handed-over and queued startup failures from the same hostStopped fact.
    stopStartingAgent: (sessionId) => stopAgent(sessionId, { cause: 'host-stop' }),
    startTimed: (id, child) => host.context().runtimeState.startupAttempts.onClock(id, child),
    closeConversation: (sessionId) => closeConversation(sessionId, true),
    logger: deps().logger,
    ...deps().idleSweep
  })

  const stopStartingChild = createStructuredAgentSessionStopStartingChild(host)
  return {
    closeConversation,
    closeForWorkspaceSleep,
    idleSweep,
    stopAgent,
    /** Expire only the matching still-starting child; its end fails queued work. */
    expireStartup: ({ sessionId, child }: StructuredAgentSessionExpiredStartup): void =>
      stopStartingChild(sessionId, child),
    stopStartingChild,
    /** The open's failed start: a direct attach records its row; a still-indexed child stops. A
     *  replaced, stopped or closed child only retires its owner. */
    failStartingChild: (
      sessionId: string,
      failed: StructuredAgentSessionProviderChildIdentity,
      verdict: AgentSessionStartFailure,
      openMs: number
    ): Promise<void> =>
      serialize(sessionId, async () => {
        const session = sessions.get(sessionId)
        const child = session?.child
        const indexed = !!child && sameProviderChild(child, failed)
        const ended = session?.lastEndedChild
        const exited =
          !child && !!ended && sameProviderChild(ended, failed) && ended.cause === 'exit'
        if (!session || (indexed ? child?.close : !exited)) {
          return
        }
        const failure = verdict.fact
        // Persisted facts cannot retain the original error; log it here.
        deps().logger.warn('a provider could not finish starting', {
          scope: 'provider-open-failed',
          sessionId,
          failure: failure.kind,
          ...failure.requestTimeout,
          retry: verdict.retry,
          openMs,
          error: verdict.cause
        })
        // The stop, the only close a direct attach's failed open gets, runs however recording ends.
        try {
          if (!host.context().runtimeState.startFlights.ownsChild(sessionId, failed)) {
            const cause = openFailureCause(exited, ended?.failure, failure)
            // A failed read or write of the row is only logged.
            await recordStructuredAgentSessionOpenFailure(session, failed, cause, () =>
              structuredAgentSessionFailureWordsContext(deps().store.getRecord(sessionId))
            ).catch((writeError: unknown) =>
              deps().logger.warn('recording a failed provider open failed', {
                scope: 'provider-open-failure',
                sessionId,
                error: writeError
              })
            )
          }
        } finally {
          if (indexed) {
            await stopAgent(sessionId, { cause: 'host-stop', reason: verdict.message, failure })
          }
        }
      }),
    dispose: (): void => {
      shutdown.abort(new AgentSessionRefusalError(AGENT_SESSION_NOT_ATTACHED))
      idleSweep.dispose()
      host.context().runtimeState.startupAttempts.dispose()
    },
    signal: shutdown.signal,
    /** Reuse open handles without waiting for startup; serialize new opens. Use before await because close may drop them. */
    conversation: async (sessionId: string): Promise<StructuredAgentSessionHostSession> => {
      shutdown.signal.throwIfAborted()
      const open = sessions.get(sessionId)
      if (open) {
        readRefusals.forget(sessionId)
        return open
      }
      if (!deps().store.getConversation(sessionId)) {
        throw missingRecord()
      }
      return serialize(sessionId, async () => {
        // Recheck at execution: queued reads may run after quit.
        shutdown.signal.throwIfAborted()
        const session = await host.open(sessionId).catch((error: unknown) => {
          throw readRefusals.refusal(sessionId, error)
        })
        shutdown.signal.throwIfAborted()
        if (!session) {
          throw missingRecord()
        }
        readRefusals.forget(sessionId)
        return session
      })
    },
    /** Retain history and unsent text; a refused close cuts no handover or start. */
    close: (
      sessionId: string,
      cause: StructuredAgentSessionCloseCause,
      { admit, keepPersonInputAfter, evictedBy }: StructuredAgentSessionHostCloseOptions = {}
    ) => {
      if (!admit) {
        cutClosingStructuredAgentSession(host, sessionId)
      }
      // Read before queueing, so a chat reopened while this waits keeps its agent.
      const closedWhenAsked = deps().store.isSessionExplicitlyClosed(sessionId)
      return serialize(sessionId, async () => {
        if (admit) {
          await admitClosingStructuredAgentSession(host, sessionId, admit, {
            keepPersonInputAfter,
            keepRestartWork: true
          })
        }
        readRefusals.forget(sessionId)
        if (deps().store.selectWritableRecord(sessionId).kind !== 'unreadable') {
          host.context().runtimeState.acquireAborts.abort(sessionId, 'closed while starting')
        }
        await holdStopClose(sessionId, () =>
          stopClosedChat(host.context(), serialize, sessionId, {
            cause,
            evictedBy,
            closedWhenAsked
          })
        )
      })
    }
  }
}

function missingRecord(): AgentSessionRefusalError {
  return agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
}
