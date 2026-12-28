import { SHARE_SCOPED } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// `agentSession.subscribeStatus` — every structured session's projected status on one stream.
//
// Session lists read turn state from here instead of replaying transcripts: one stream per client
// covers every session, and unlike a transcript subscription it retains none of them.

import { prepareStructuredTabsIfSupported } from '../../session-tabs/structured-session-tab-restore'
import { defineStreamingMethod, type RpcContext } from '../../../core'
import { requireStructuredHost as requireHost } from '../creation/structured-agent-session-gate'
import { structuredAgentSessionStatusSubscriptionId } from './structured-agent-session-subscription-id'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'
import type {
  AgentSessionClosedChat,
  AgentSessionStatusSummary
} from '../../../../../../shared/agent-session/agent-session-wire'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { runsForBot } from '../../../../../bots/chats/bot-session-tabs'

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
    // Every session's status on one stream: the phone's chat reads the host's "Stopping…" from it.
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: null,
    handler: async (_params, ctx, emit) => {
      const restoration = prepareStructuredTabsIfSupported(ctx)
      if (restoration) {
        await restoration
      }
      const host = requireHost(ctx)
      const subscriptionId = structuredAgentSessionStatusSubscriptionId(ctx)
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      // A workspace teammate's stream carries the agent's workspaces' chats; any other teammate's,
      // only their own chats on the shared bot.
      const teammate = await openTeammateChatFilter(ctx)
      const scoped = teammate?.listed ?? botShareScopedView(ctx)?.['agentSession.subscribeStatus']
      const listed = scoped ?? (() => true)
      const removals = scoped
        ? scopedRemovals(scoped, (sessionId) => Boolean(host.deps.store.getConversation(sessionId)))
        : null
      const mobile = ctx.clientKind === 'mobile'
      // Closed chats go to the owner's desktops only: never a scoped reader or a phone.
      const readsClosedChats = !scoped && !mobile
      const readableClosedChats = (chats: readonly AgentSessionClosedChat[]) =>
        chats.filter((chat) => clientReadsStructuredSessionAgent(ctx, chat.agent))
      const project = (session: AgentSessionStatusSummary): AgentSessionStatusSummary => {
        const base = mobile ? projectMobileStatusSummary(session) : session
        return ctx.runtime.bots !== undefined &&
          runsForBot(ctx.runtime.bots, session.sessionId, host)
          ? { ...base, keepRunningOnClose: true }
          : base
      }
      const stopStatus = host.subscribeStatus({
        id: subscriptionId,
        readsAgent: (agent) => clientReadsStructuredSessionAgent(ctx, agent),
        emit: (event) => {
          if (event.type === 'snapshot') {
            const visible = event.sessions.filter(
              (session) =>
                clientReadsStructuredSessionAgent(ctx, session.agent) && listed(session.sessionId)
            )
            removals?.sent(visible)
            const { closedChats, ...snapshot } = event
            emit({
              ...snapshot,
              ...(closedChats && readsClosedChats
                ? { closedChats: readableClosedChats(closedChats) }
                : {}),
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
          } else if (event.type === 'closed-chats') {
            const upsert = readableClosedChats(event.upsert)
            if (readsClosedChats && (upsert.length > 0 || event.gone.length > 0)) {
              emit({ ...event, upsert })
            }
          } else if (event.type === 'removed') {
            const sessionIds = removals ? removals.removed(event.sessionIds) : event.sessionIds
            if (sessionIds.length > 0) {
              emit({ ...event, sessionIds })
            }
          } else if (event.type === 'end') {
            emit(event)
          } else if (
            // Named, so a new event type reaches no reader until it is scoped here.
            event.type === 'status' &&
            clientReadsStructuredSessionAgent(ctx, event.session.agent) &&
            listed(event.session.sessionId)
          ) {
            removals?.sent([event.session])
            emit({ ...event, session: project(event.session) })
          }
        }
      })
      dispose = () => {
        stopStatus()
        teammate?.dispose()
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
]
