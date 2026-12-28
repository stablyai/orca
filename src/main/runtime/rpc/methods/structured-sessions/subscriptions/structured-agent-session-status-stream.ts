import { SHARE_SCOPED } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// `agentSession.subscribeStatus` — every structured session's projected status on one stream.
//
// Session lists read turn state from here instead of replaying transcripts: one stream per client
// covers every session, and unlike a transcript subscription it retains none of them.

import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { prepareStructuredTabsIfSupported } from '../../session-tabs/structured-session-tab-restore'
import { defineStreamingMethod, type RpcContext } from '../../../core'
import { denyRpcMethodForCaller } from '../../../callers/rpc-caller-scope'
import { requireStructuredHost as requireHost } from '../creation/structured-agent-session-gate'
import { structuredAgentSessionStatusSubscriptionId } from './structured-agent-session-subscription-id'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'
import type {
  AgentSessionChatPlaces,
  AgentSessionConversationName,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { structuredSummaryConversationNaming } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-summary'
import { openTeammateChatFilter } from '../../../../../bots/team-share/teammate-workspace-view'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { runsForBot } from '../../../../../bots/chats/bot-session-tabs'

function isEligibleChatPlaceRecord(
  record: AgentSessionConversationView | null | undefined
): record is AgentSessionConversationView {
  return (
    record != null &&
    record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    !record.neverStarted &&
    record.location.workspaceId.length > 0 &&
    Number.isFinite(record.updatedAt)
  )
}

function projectNamingNotesAndPlaces(options: {
  notes: readonly AgentSessionConversationName[] | undefined
  includePlaces: boolean
  replace: boolean
  excludedPlaceIds: Set<string> | null
  getConversation: (sessionId: string) => AgentSessionConversationView | null
  visible: (sessionId: string, record: AgentSessionConversationView) => boolean
}): {
  conversationNames?: AgentSessionConversationName[]
  chatPlaces?: AgentSessionChatPlaces
} {
  const { notes, includePlaces, replace, excludedPlaceIds, getConversation, visible } = options
  if (replace) {
    excludedPlaceIds?.clear()
  }
  if (!notes) {
    return includePlaces
      ? { chatPlaces: { workspaces: [], positions: [], ...(replace ? { replace: true } : {}) } }
      : {}
  }
  const conversationNames: AgentSessionConversationName[] = []
  const workspaceIndex = includePlaces ? new Map<string, number>() : null
  const workspaces: string[] = []
  const positions: ([number, number] | null)[] = []
  for (const note of notes) {
    const record = getConversation(note.sessionId)
    if (!record || !visible(note.sessionId, record)) {
      continue
    }
    conversationNames.push(note)
    if (!workspaceIndex) {
      continue
    }
    if (!isEligibleChatPlaceRecord(record)) {
      positions.push(null)
      excludedPlaceIds?.add(note.sessionId)
      continue
    }
    excludedPlaceIds?.delete(note.sessionId)
    const { workspaceId } = record.location
    let index = workspaceIndex.get(workspaceId)
    if (index === undefined) {
      index = workspaces.length
      workspaceIndex.set(workspaceId, index)
      workspaces.push(workspaceId)
    }
    positions.push([index, record.updatedAt])
  }
  return {
    conversationNames,
    ...(includePlaces
      ? { chatPlaces: { workspaces, positions, ...(replace ? { replace: true } : {}) } }
      : {})
  }
}

function admitExcludedPlaceholderEvent(
  host: ReturnType<typeof requireHost>,
  sessionId: string,
  excludedPlaceIds: Set<string>,
  activeSessionIds: () => string[]
): AgentSessionStatusEvent | null {
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    excludedPlaceIds.delete(sessionId)
    return null
  }
  if (!isEligibleChatPlaceRecord(record)) {
    return null
  }
  excludedPlaceIds.delete(sessionId)
  return {
    type: 'snapshot',
    sessions: [],
    namingActiveSessionIds: activeSessionIds(),
    conversationNames: [
      {
        sessionId: record.sessionId,
        conversationName: record.conversationName ?? null,
        agent: record.provider,
        ...structuredSummaryConversationNaming(
          record,
          host.deps.conversationNaming?.failure(record.sessionId)
        )
      }
    ],
    chatPlaces: {
      workspaces: [record.location.workspaceId],
      positions: [[0, record.updatedAt]]
    }
  }
}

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
      const includeChatPlaces =
        !mobile &&
        !scoped &&
        (ctx.callerScope === undefined ||
          denyRpcMethodForCaller(
            ctx.callerScope,
            'aiVault.listSessions',
            'workspace',
            'not-shared'
          ) === null)
      const project = (session: AgentSessionStatusSummary): AgentSessionStatusSummary => {
        const base = mobile ? projectMobileStatusSummary(session) : session
        return ctx.runtime.bots !== undefined &&
          runsForBot(ctx.runtime.bots, session.sessionId, host)
          ? { ...base, keepRunningOnClose: true }
          : base
      }
      const recordVisible = (sessionId: string, record: AgentSessionConversationView): boolean =>
        clientReadsStructuredSessionAgent(ctx, record.provider) && listed(sessionId)
      const filterVisibleSessionIds = (sessionIds: readonly string[]): string[] =>
        sessionIds.filter((sessionId) => {
          const record = host.deps.store.getConversation(sessionId)
          return record != null && recordVisible(sessionId, record)
        })
      let initialNamingSent = false
      let lastNamingActiveSessionIds: string[] = []
      const excludedPlaceIds = includeChatPlaces ? new Set<string>() : null
      const currentNamingActive = (): string[] =>
        host.deps.conversationNaming
          ? filterVisibleSessionIds(host.deps.conversationNaming.activeSessionIds())
          : lastNamingActiveSessionIds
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
            const isNamingSnapshot = event.namingActiveSessionIds !== undefined
            const includePlaces = includeChatPlaces && isNamingSnapshot
            const replace = includePlaces && !initialNamingSent
            if (isNamingSnapshot) {
              initialNamingSent = true
            }
            const namingActiveSessionIds = event.namingActiveSessionIds
              ? filterVisibleSessionIds(event.namingActiveSessionIds)
              : undefined
            if (includePlaces && namingActiveSessionIds) {
              lastNamingActiveSessionIds = namingActiveSessionIds
            }
            const projectedNaming = projectNamingNotesAndPlaces({
              notes: event.conversationNames,
              includePlaces,
              replace,
              excludedPlaceIds,
              getConversation: (sessionId) => host.deps.store.getConversation(sessionId),
              visible: recordVisible
            })
            emit({
              ...event,
              ...projectedNaming,
              ...(namingActiveSessionIds ? { namingActiveSessionIds } : {}),
              sessions: visible.map(project)
            })
          } else if (event.type === 'removed') {
            if (removals) {
              const sessionIds = removals.removed(event.sessionIds)
              if (sessionIds.length > 0) {
                emit({ ...event, sessionIds })
              }
            } else if (includeChatPlaces) {
              const deletedSessionIds = event.sessionIds.filter(
                (sessionId) => !host.deps.store.getConversation(sessionId)
              )
              for (const sessionId of deletedSessionIds) {
                excludedPlaceIds?.delete(sessionId)
              }
              emit(deletedSessionIds.length > 0 ? { ...event, deletedSessionIds } : event)
            } else {
              emit(event)
            }
          } else if (event.type !== 'status') {
            emit(event)
          } else if (
            clientReadsStructuredSessionAgent(ctx, event.session.agent) &&
            listed(event.session.sessionId)
          ) {
            removals?.sent([event.session])
            if (excludedPlaceIds?.has(event.session.sessionId)) {
              const admitted = admitExcludedPlaceholderEvent(
                host,
                event.session.sessionId,
                excludedPlaceIds,
                currentNamingActive
              )
              if (admitted) {
                emit(admitted)
              }
            }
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
