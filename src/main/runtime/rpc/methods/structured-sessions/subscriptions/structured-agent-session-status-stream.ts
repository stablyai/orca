// `agentSession.subscribeStatus` — every structured session's projected status on one stream.
//
// Session lists read turn state from here instead of replaying transcripts: one stream per client
// covers every session, and unlike a transcript subscription it retains none of them.

import { prepareStructuredTabsIfSupported } from '../../session-tabs/structured-session-tab-restore'
import { defineStreamingMethod, type RpcContext } from '../../../core'
import { requireStructuredHost as requireHost } from '../creation/structured-agent-session-gate'
import { structuredAgentSessionStatusSubscriptionId } from './structured-agent-session-subscription-id'
import { clientReadsStructuredSessionAgent } from '../structured-agent-session-policy'

/** Ties a stream to both ends that can close it — the runtime's subscription registry and the
 *  transport abort — so either one runs `onClose` exactly once. */
export function bindStructuredAgentSessionStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void,
  /** The client may end this one stream by its request id, as a shared connection does. */
  byRequest = false
): { isClosed: () => boolean; close: () => void } {
  const requestId = byRequest ? ctx.requestId : undefined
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

export const STRUCTURED_AGENT_SESSION_STATUS_METHODS = [
  defineStreamingMethod({
    name: 'agentSession.subscribeStatus',
    permission: 'workspace',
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
      dispose = host.subscribeStatus({
        id: subscriptionId,
        readsAgent: (agent) => clientReadsStructuredSessionAgent(ctx, agent),
        emit: (event) => {
          if (event.type === 'snapshot') {
            emit({
              ...event,
              ...(event.conversationNames
                ? {
                    conversationNames: event.conversationNames.filter((note) => {
                      const record = host.deps.store.getConversation(note.sessionId)
                      return record && clientReadsStructuredSessionAgent(ctx, record.provider)
                    })
                  }
                : {}),
              ...(event.namingActiveSessionIds
                ? {
                    namingActiveSessionIds: event.namingActiveSessionIds.filter((sessionId) => {
                      const record = host.deps.store.getConversation(sessionId)
                      return record && clientReadsStructuredSessionAgent(ctx, record.provider)
                    })
                  }
                : {}),
              sessions: event.sessions.filter((session) =>
                clientReadsStructuredSessionAgent(ctx, session.agent)
              )
            })
          } else if (
            event.type !== 'status' ||
            clientReadsStructuredSessionAgent(ctx, event.session.agent)
          ) {
            emit(event)
          }
        }
      })
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
]
