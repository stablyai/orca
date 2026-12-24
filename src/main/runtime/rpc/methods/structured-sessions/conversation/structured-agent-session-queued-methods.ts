import {
  SHARE_BY_ENVELOPE_SESSION,
  SHARE_BY_SESSION
} from '../../../../../../shared/bots/bot-share-rpc-methods'
// Do not gate queued-card actions on queued-messages.v2: hosts without it still publish unsent cards. Older pre-queue/edit hosts lack the methods.

import { defineMethod } from '../../../core'
import {
  requireStructuredSessionHost as requireSessionHost,
  requireStructuredCleanupHost,
  structuredCallerFor as callerFor,
  structuredSendCallerFor as sendCallerFor
} from '../creation/structured-agent-session-gate'
import {
  QueuedMessageActionParams,
  QueuedMessagesResumeParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  QueuedMessageSendParams,
  QueuedMessagesSendAllParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import {
  QueuedMessageMoveParams,
  QueuedMessageUpdateParams,
  QueuedMessageEditHoldParams,
  SendNowParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { typedByOf } from '../../../callers/rpc-caller-typed-by'
import { readsQueuedImageCards } from '../attachments/structured-agent-session-queued-image-capability'

export const STRUCTURED_AGENT_SESSION_QUEUED_METHODS = [
  defineMethod({
    name: 'agentSession.queuedMessageUpdate',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessageUpdateParams,
    handler: async (params, ctx) => {
      // A changed card is the editor's words now: it posts as whoever typed the edit.
      const typedBy = typedByOf(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).queuedMessageUpdate(
        callerFor(ctx),
        {
          ...params,
          ...(typedBy ? { typedBy } : {}),
          queuedImageCards: readsQueuedImageCards(ctx)
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSession.queuedMessageEditHold',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: QueuedMessageEditHoldParams,
    handler: async (params, ctx) => {
      // Releasing a lease is cleanup: no admission condition may strand it until its deadline.
      const host =
        params.action === 'release'
          ? requireStructuredCleanupHost(ctx)
          : requireSessionHost(ctx, params.sessionId)
      return host.queuedMessageEditHold(callerFor(ctx), params)
    }
  }),
  defineMethod({
    name: 'agentSession.sendNow',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: SendNowParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.sessionId).mutations.sendNow(
        params.sessionId,
        params.clientMessageId
      )
  }),
  defineMethod({
    name: 'agentSession.queuedMessageSend',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessageSendParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageSend(
        sendCallerFor(ctx),
        params
      )
  }),
  defineMethod({
    name: 'agentSession.queuedMessagesSendAll',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessagesSendAllParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessagesSendAll(
        sendCallerFor(ctx),
        params
      )
  }),
  defineMethod({
    name: 'agentSession.queuedMessageDelete',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessageActionParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageDelete(callerFor(ctx), params)
  }),
  defineMethod({
    name: 'agentSession.queuedMessageMove',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessageMoveParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageMove(callerFor(ctx), params)
  }),
  defineMethod({
    name: 'agentSession.queuedMessagesResume',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: QueuedMessagesResumeParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessagesResume(
        callerFor(ctx),
        params
      )
  })
]
