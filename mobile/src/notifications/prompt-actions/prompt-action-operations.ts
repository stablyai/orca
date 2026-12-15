import * as z from 'zod'
import { AgentPromptRespondResultSchema } from '../../../../src/shared/rpc-contract/agent-prompt-params'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

/** `agentPrompt.respond` from #51423. A refusal comes back as `ok: false` with a reason, not as an error. */
export const agentPromptRespond = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-prompt.respond',
    method: 'agentPrompt.respond',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'agent-prompt-respond',
      z.lazy(() => AgentPromptRespondResultSchema)
    )
  })
)
