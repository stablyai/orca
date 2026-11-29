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

/** Ties a stream to both ends that can close it — the runtime's subscription registry and the
 *  transport abort — so either one runs `onClose` exactly once. With `requestId`, a client on a
 *  shared socket can also end this one stream by the request that opened it. */
export function bindStructuredAgentSessionStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void,
  requestId?: string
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
      ctx.connectionId,
      requestId
    )
  } else {
    ctx.runtime.registerSubscriptionCleanup(subscriptionId, cleanup, ctx.connectionId, requestId)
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
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      // A workspace teammate's stream carries the agent's workspaces' chats; any other teammate's,
      // only their own chats on the shared bot.
      const teammate = await openTeammateChatFilter(ctx)
      const listed =
        teammate?.listed ??
        botShareScopedView(ctx)?.['agentSession.subscribeStatus'] ??
        (() => true)
      const mobile = ctx.clientKind === 'mobile'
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
          } else if (
            event.type !== 'status' ||
            (clientReadsStructuredSessionAgent(ctx, event.session.agent) &&
              listed(event.session.sessionId))
          ) {
            emit(event.type === 'status' ? { ...event, session: project(event.session) } : event)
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
