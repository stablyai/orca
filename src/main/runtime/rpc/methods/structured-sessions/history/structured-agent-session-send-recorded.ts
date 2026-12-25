import type * as z from 'zod'
import { SHARE_BY_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// A client that lost a send's reply asks here instead of searching the history pages it loaded.

import {
  EarlierOperationsParams,
  SendRecordedParams,
  type EarlierOperationsResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import type { SendRecordedResult } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-result'
import type { StructuredSendAnswer } from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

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
    handler: async (params, ctx): Promise<z.infer<typeof SendRecordedResult>> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const answer = await host.sendAnswer(params.sessionId, params.clientMessageId)
      return {
        recorded: sendRecorded(answer),
        disposition:
          answer.kind === 'refused'
            ? 'rejected'
            : answer.kind === 'unreadable'
              ? 'unknown'
              : answer.kind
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
