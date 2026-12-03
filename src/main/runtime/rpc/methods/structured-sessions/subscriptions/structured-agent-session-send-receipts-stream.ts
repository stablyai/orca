// A transcript on this desktop asks for Claude's receipts; phones, paired desktops and the CLI never get them.

import { defineStreamingMethod } from '../../../core'
import { SubscribeSendReceiptsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { attachClaudeSendReceiptReader } from '../../../../../claude/structured/turns/claude-send-receipts'
import { structuredAgentSessionSendReceiptSubscriptionId } from './structured-agent-session-subscription-id'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'

export const STRUCTURED_AGENT_SESSION_SEND_RECEIPT_METHODS = [
  defineStreamingMethod({
    name: 'agentSession.subscribeSendReceipts',
    permission: 'workspace',
    params: SubscribeSendReceiptsParams,
    handler: async (params, ctx, emit) => {
      if (ctx.caller?.kind !== 'desktop') {
        return
      }
      let detach = (): void => {}
      const stream = bindStructuredAgentSessionStream(
        ctx,
        structuredAgentSessionSendReceiptSubscriptionId(ctx, params.sessionId),
        () => detach()
      )
      if (stream.isClosed()) {
        return
      }
      detach = attachClaudeSendReceiptReader(params.sessionId, (clientMessageId) =>
        emit({ clientMessageId })
      )
    }
  })
]
