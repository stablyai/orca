import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
// A client that lost a send's reply asks here instead of searching the history pages it loaded.

import {
  EarlierOperationsParams,
  SendRecordedParams,
  type EarlierOperationsResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { StructuredSendAnswer } from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import type { AgentSessionDeliveryFact } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-settlement'
import { orderStructuredSendAdmission } from '../conversation/structured-agent-session-send-admission-order'

/** Recorded in any state, as a loaded row or card settles a send; a rejection stays in history, as a live reply's does. */
function sendRecorded(answer: StructuredSendAnswer): boolean {
  switch (answer.kind) {
    case 'waiting':
    case 'withdrawn':
    case 'accepted':
    case 'rejected':
    case 'unknown':
      return true
    case 'refused':
    case 'absent':
    case 'unreadable':
      return false
  }
}

export const STRUCTURED_AGENT_SESSION_SEND_RECORDED_METHODS = [
  defineMethod({
    name: 'agentSession.sendRecorded',
    permission: 'workspace',
    share: 'not-shared',
    params: SendRecordedParams,
    handler: async (
      params,
      ctx
    ): Promise<{
      recorded: boolean
      confirmedAbsent?: true
      submission?: AgentSessionDeliveryFact
      ownedByQueue?: true
    }> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const answer = await orderStructuredSendAdmission(
        ctx.runtime,
        params.sessionId,
        params.clientMessageId,
        () => host.sendAnswer(params.sessionId, params.clientMessageId, true)
      )
      const submission: AgentSessionDeliveryFact | undefined =
        answer.kind === 'accepted' && answer.submission?.clientMessageId !== params.clientMessageId
          ? { clientMessageId: params.clientMessageId, dispatchState: 'accepted', reason: null }
          : answer.submission
      return {
        recorded: sendRecorded(answer),
        ...(answer.kind === 'absent' || answer.kind === 'refused' ? { confirmedAbsent: true } : {}),
        ...(submission ? { submission } : {}),
        ...(answer.ownedByQueue ? { ownedByQueue: true } : {})
      }
    }
  }),
  defineMethod({
    name: 'agentSession.earlierOperations',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: EarlierOperationsParams,
    handler: async (params, ctx): Promise<EarlierOperationsResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const reads = await host.journalReads(params.sessionId)
      const result = await reads.input({
        kind: 'earlier-operations',
        operationIds: params.operationIds,
        beforeSequence: params.beforeSequence,
        ...(params.epoch ? { epoch: params.epoch } : {})
      })
      return { earliestSequence: result.earliestSequence, supportsFromSequence: true }
    }
  })
]
