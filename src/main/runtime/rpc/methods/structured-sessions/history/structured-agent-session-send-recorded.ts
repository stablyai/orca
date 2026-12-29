import { SHARE_BY_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// A client that lost a send's reply asks here instead of searching the history pages it loaded.

import {
  EarlierOperationsParams,
  SendRecordedParams,
  type EarlierOperationsResult,
  type SendRecordedResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { StructuredSendAnswer } from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** Recorded in any state, as a loaded row or card settles a send; a rejection stays in history, as a live reply's does. */
function sendRecordedResult(answer: StructuredSendAnswer): SendRecordedResult {
  switch (answer.kind) {
    case 'waiting':
    case 'withdrawn':
    case 'accepted':
    case 'unknown':
      return { recorded: true, disposition: answer.kind }
    case 'rejected':
      return {
        recorded: true,
        disposition: answer.cancelled ? 'withdrawn' : 'rejected',
        cancelled: answer.cancelled
      }
    case 'refused':
      return { recorded: false, disposition: 'rejected' }
    case 'absent':
      return { recorded: false, disposition: 'absent' }
    case 'unreadable':
      return { recorded: false, disposition: 'unknown' }
  }
}

export const STRUCTURED_AGENT_SESSION_SEND_RECORDED_METHODS = [
  defineMethod({
    name: 'agentSession.sendRecorded',
    permission: 'workspace',
    share: 'not-shared',
    // Whether the host recorded a send, for one the phone lost track of; gated on agent-session.send-recorded.v1.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SendRecordedParams,
    handler: async (params, ctx): Promise<SendRecordedResult> => {
      const { sessionId, clientMessageId } = params
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      if (!params.closeIfAbsent) {
        return sendRecordedResult(await host.reads.sendAnswer(sessionId, clientMessageId))
      }
      const answer = await host.closeLostSend(sessionId, clientMessageId)
      return answer.kind === 'absent' || answer.kind === 'refused'
        ? { ...sendRecordedResult(answer), recorded: false, neverAdmitted: true }
        : sendRecordedResult(answer)
    }
  }),
  defineMethod({
    name: 'agentSession.earlierOperations',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    // Indexed lookup for accepted operations older than the currently loaded history window.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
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
