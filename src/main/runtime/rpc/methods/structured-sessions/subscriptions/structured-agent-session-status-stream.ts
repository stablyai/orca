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
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { runsForBot } from '../../../../../bots/chats/bot-session-tabs'
import { refusesTerminalCopy } from '../../../../../ai-vault/structured-sessions/structured-session-ownership'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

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
  const registration = ctx.runtime.parts.events.subscriptions.registerOwned(
    subscriptionId,
    cleanup,
    ctx.connectionId
  )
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
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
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
      const membershipOf = (sessionId: string) => ({
        forBot: runsForBot(ctx.runtime.parts.bots.records, sessionId, host),
        noCopy: refusesTerminalCopy(sessionId, host)
      })
      const published = new Map<
        string,
        { session: AgentSessionStatusSummary; membership: ReturnType<typeof membershipOf> }
      >()
      const project = (session: AgentSessionStatusSummary): AgentSessionStatusSummary => {
        const base = mobile ? projectMobileStatusSummary(session) : session
        const membership = membershipOf(session.sessionId)
        published.set(session.sessionId, { session, membership })
        return {
          ...base,
          ...(membership.forBot ? { keepRunningOnClose: true as const } : {}),
          noTerminalCopy: membership.noCopy
        }
      }
      const stopStatus = host.subscribeStatus({
        id: subscriptionId,
        readsAgent: (agent) => clientReadsStructuredSessionAgent(ctx, agent),
        emit: (event) => {
          if (event.type === 'removed') {
            event.sessionIds.forEach((sessionId) => published.delete(sessionId))
          }
          if (event.type === 'snapshot') {
            published.clear()
            const visible = event.sessions.filter(
              (session) =>
                clientReadsStructuredSessionAgent(ctx, session.agent) && listed(session.sessionId)
            )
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
          } else if (event.type === 'removed' && removals) {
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
            removals?.sent([event.session])
            emit({ ...event, session: project(event.session) })
          }
        }
      })
      // A bot or worker assignment can change while the chat itself reports nothing new.
      // Ignore `botsChanged` with `kinds: ['workers']`: progress ticks emit it without changing ownership,
      // while real Dispatch writes emit `agentOrchestrationChanged`.
      const stopRoster = ctx.runtime.parts.events.clientEvents.on(
        (event) => {
          const relevant =
            event.type === 'agentOrchestrationChanged' ||
            (event.type === 'botsChanged' &&
              (event.kinds === undefined || event.kinds.includes('bot')))
          if (!relevant) {
            return
          }
          for (const { session, membership } of published.values()) {
            const now = membershipOf(session.sessionId)
            if (
              listed(session.sessionId) &&
              (now.forBot !== membership.forBot || now.noCopy !== membership.noCopy)
            ) {
              emit({ type: 'status', session: project(session) })
            }
          }
        },
        { consumesTerminalSideEffects: false }
      )
      dispose = () => {
        stopStatus()
        stopRoster()
        teammate?.dispose()
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
]
