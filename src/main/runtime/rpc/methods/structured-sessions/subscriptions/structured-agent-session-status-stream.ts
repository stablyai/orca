import { watchWorkerTabs } from '../../../../orchestration/dock/worker-tab-activity'
import { isPersonCaller } from '../../orchestration/access/worker-approval-access'
import { SHARE_SCOPED } from '../../../../../../shared/bots/bot-share-rpc-methods'
// `agentSession.subscribeStatus` — every structured session's projected status on one stream.
//
// Session lists read turn state from here instead of replaying transcripts: one stream per client
// covers every session, and unlike a transcript subscription it retains none of them.

import { prepareStructuredTabsIfSupported } from '../../session-tabs/structured-session-tab-restore'
import { defineStreamingMethod, type RpcContext } from '../../../core'
import { requireStructuredHost as requireHost } from '../creation/structured-agent-session-gate'
import { structuredAgentSessionStatusSubscriptionId } from './structured-agent-session-subscription-id'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { runsForBot } from '../../../../../bots/bot-session-tabs'
import { renamedStructuredStatusSummary } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-summary'

/** Ties a stream to both ends that can close it — the runtime's subscription registry and the
 *  transport abort — so either one runs `onClose` exactly once. */
export function bindStructuredAgentSessionStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void
): { isClosed: () => boolean; close: () => void } {
  let closed = false
  let releaseTransportSubscription = (): void => {}
  const onTransportAbort = (): void => releaseTransportSubscription()
  const cleanup = (): void => {
    closed = true
    ctx.signal?.removeEventListener('abort', onTransportAbort)
    onClose()
  }
  let registration: { releaseIfCurrent: () => void }
  if (typeof ctx.runtime.registerOwnedSubscriptionCleanup === 'function') {
    registration = ctx.runtime.registerOwnedSubscriptionCleanup(
      subscriptionId,
      cleanup,
      ctx.connectionId
    )
  } else {
    ctx.runtime.registerSubscriptionCleanup(subscriptionId, cleanup, ctx.connectionId)
    registration = { releaseIfCurrent: () => ctx.runtime.cleanupSubscription(subscriptionId) }
  }
  releaseTransportSubscription = registration.releaseIfCurrent
  ctx.signal?.addEventListener('abort', onTransportAbort, { once: true })
  if (ctx.signal?.aborted) {
    onTransportAbort()
  }
  return { isClosed: () => closed, close: () => releaseTransportSubscription() }
}

/** Mobile status feed consumers read neither prompt text nor assistant message previews. */
export function projectMobileStatusSummary(
  session: AgentSessionStatusSummary
): AgentSessionStatusSummary {
  if (session.latestPrompt === '' && session.lastAssistantMessage === undefined) {
    return session
  }
  const { lastAssistantMessage: _lastAssistantMessage, ...rest } = session
  return { ...rest, latestPrompt: '' }
}

/** A scoped stream hears of a removal only for chats it was sent, its scope lists, or that no longer
 *  exist: a closed chat outside the scope stays hidden, while a deleted chat, which the scope can no
 *  longer resolve, still leaves, even when its tombstone replays before the snapshot. */
function scopedRemovals(
  listed: (sessionId: string) => boolean,
  exists: (sessionId: string) => boolean
) {
  const sent = new Set<string>()
  return {
    sent: (sessions: readonly AgentSessionStatusSummary[]) => {
      for (const { sessionId } of sessions) {
        sent.add(sessionId)
      }
    },
    removed: (sessionIds: readonly string[]) =>
      sessionIds.filter(
        (sessionId) => sent.delete(sessionId) || listed(sessionId) || !exists(sessionId)
      )
  }
}

export const STRUCTURED_AGENT_SESSION_STATUS_METHODS = [
  defineStreamingMethod({
    name: 'agentSession.subscribeStatus',
    permission: 'workspace',
    share: SHARE_SCOPED,
    params: null,
    handler: async (_params, ctx, emit) => {
      const restoration = prepareStructuredTabsIfSupported(ctx)
      if (restoration) {
        await restoration
      }
      const host = requireHost(ctx)
      const subscriptionId = structuredAgentSessionStatusSubscriptionId(ctx)
      let stopStatus: (() => void) | undefined
      let workers: ReturnType<typeof watchWorkerTabs> | undefined
      let teammate: Awaited<ReturnType<typeof openTeammateChatFilter>> = null
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => {
        workers?.close()
        stopStatus?.()
        teammate?.dispose()
      })
      if (stream.isClosed()) {
        return
      }
      // A workspace teammate's stream carries the agent's workspaces' chats; any other teammate's,
      // only their own chats on the shared bot.
      try {
        teammate = await openTeammateChatFilter(ctx)
        if (stream.isClosed()) {
          teammate?.dispose()
          return
        }
        const scoped = teammate?.listed ?? botShareScopedView(ctx)?.['agentSession.subscribeStatus']
        const listed = scoped ?? (() => true)
        const removals = scoped
          ? scopedRemovals(scoped, (sessionId) =>
              Boolean(host.deps.store.getConversation(sessionId))
            )
          : null
        const mobile = ctx.clientKind === 'mobile'
        // Dock data is not shared with teammates, plugins or forwarded agent calls.
        workers =
          !mobile &&
          isPersonCaller(ctx) &&
          !ctx.plugin &&
          ctx.callerScope?.kind !== 'bot-share' &&
          !ctx.orchestrationCaller &&
          !teammate
            ? watchWorkerTabs(ctx.runtime, (id) => {
                const session = host.readStatusSummary(id)
                if (!session) {
                  workers?.remove([id])
                  return
                }
                if (
                  !stream.isClosed() &&
                  listed(id) &&
                  clientReadsStructuredSessionAgent(ctx, session.agent)
                ) {
                  // The naming snapshot can precede a live chat's queued journal projection.
                  const current = renamedStructuredStatusSummary(
                    session,
                    {
                      getConversation: (key) => host.deps.store.getConversation(key),
                      namingFailure: (key) => host.deps.conversationNaming?.failure(key)
                    },
                    id
                  )
                  emit({ type: 'status', session: project(current ?? session) })
                }
              })
            : undefined
        const project = (session: AgentSessionStatusSummary): AgentSessionStatusSummary => {
          const workerTabActivity = workers?.activity(session.sessionId)
          const base = mobile
            ? projectMobileStatusSummary(session)
            : workerTabActivity
              ? { ...session, workerTabActivity }
              : session
          return ctx.runtime.bots !== undefined &&
            runsForBot(ctx.runtime.bots, session.sessionId, host)
            ? { ...base, keepRunningOnClose: true }
            : base
        }
        stopStatus = host.subscribeStatus({
          id: subscriptionId,
          readsAgent: (agent) => clientReadsStructuredSessionAgent(ctx, agent),
          emit: (event) => {
            if (stream.isClosed()) {
              return
            }
            if (event.type === 'snapshot') {
              const visible = event.sessions.filter(
                (session) =>
                  clientReadsStructuredSessionAgent(ctx, session.agent) && listed(session.sessionId)
              )
              workers?.add(visible.map((session) => session.sessionId))
              removals?.sent(visible)
              emit({
                ...event,
                ...(event.conversationNames
                  ? {
                      conversationNames: event.conversationNames.filter((note) => {
                        const record = host.deps.store.getConversation(note.sessionId)
                        return (
                          record &&
                          clientReadsStructuredSessionAgent(ctx, record.provider) &&
                          listed(note.sessionId)
                        )
                      })
                    }
                  : {}),
                ...(event.namingActiveSessionIds
                  ? {
                      namingActiveSessionIds: event.namingActiveSessionIds.filter((sessionId) => {
                        const record = host.deps.store.getConversation(sessionId)
                        return (
                          record &&
                          clientReadsStructuredSessionAgent(ctx, record.provider) &&
                          listed(sessionId)
                        )
                      })
                    }
                  : {}),
                sessions: visible.map(project)
              })
            } else if (event.type === 'removed') {
              workers?.remove(event.sessionIds)
              if (!removals) {
                emit(event)
                return
              }
              const sessionIds = removals.removed(event.sessionIds)
              if (sessionIds.length > 0) {
                emit({ ...event, sessionIds })
              }
            } else if (event.type !== 'status') {
              emit(event)
            } else if (
              clientReadsStructuredSessionAgent(ctx, event.session.agent) &&
              listed(event.session.sessionId)
            ) {
              workers?.add([event.session.sessionId])
              removals?.sent([event.session])
              emit({ ...event, session: project(event.session) })
            }
          }
        })
        // The initial snapshot may synchronously close the stream before subscribeStatus returns.
        if (stream.isClosed()) {
          stopStatus?.()
        }
      } catch (error) {
        stream.close()
        throw error
      }
    }
  })
]
