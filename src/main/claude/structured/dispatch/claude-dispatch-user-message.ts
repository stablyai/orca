import type { McpAppModelContextSend } from '../../../native-chat/mcp-apps/mcp-app-model-context'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import { withClaudeMcpAppContext } from '../mcp-apps/claude-mcp-apps'
import { claudeDispatchContentKey } from './claude-structured-dispatch-content'

export function claudeDispatchUserMessage(
  content: unknown[],
  context: McpAppModelContextSend | null,
  currentWaiter: () => ClaudeDispatchWaiter | undefined
) {
  if (!context) {
    return { role: 'user', content }
  }
  let writtenContent: unknown[] | undefined
  return {
    role: 'user',
    // Admission can still yield. Bind replay to the exact frame the transport first reads.
    get content() {
      const waiter = currentWaiter()
      if (!waiter) {
        return content
      }
      if (!writtenContent) {
        writtenContent = withClaudeMcpAppContext(content, context.text)
        waiter.replayContentKey = claudeDispatchContentKey(writtenContent)
      }
      return writtenContent
    }
  }
}
