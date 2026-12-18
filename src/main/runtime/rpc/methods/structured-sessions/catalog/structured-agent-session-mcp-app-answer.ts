import { McpAppConfirmationRequired } from '../../../../../native-chat/mcp-apps/mcp-app-confirmation'
import { McpAppToolOutcomeUnknown } from '../../../../../native-chat/mcp-apps/mcp-app-tool-outcome'
import type {
  AgentSessionMcpAppCallToolResult,
  AgentSessionMcpAppRequestResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

export async function answerMcpAppRequest<T>(
  run: () => Promise<T>
): Promise<
  AgentSessionMcpAppRequestResult<T> | Extract<AgentSessionMcpAppCallToolResult, { ok: false }>
> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (error instanceof McpAppToolOutcomeUnknown) {
      return {
        ok: false,
        message: error.message,
        unknownOutcome: true,
        ...(error.previousTool && { previousTool: error.previousTool }),
        ...(error.attemptId && { attemptId: error.attemptId }),
        ...(error.receipt && { receipt: error.receipt })
      }
    }
    if (error instanceof McpAppConfirmationRequired) {
      return { ok: false, message: error.message, confirm: { tool: error.tool } }
    }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
