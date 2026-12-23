import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

const sourceQueues = new Map<string, Promise<void>>()
const botQueues = new Map<string, Promise<void>>()

function botIdForSource(runtime: OrcaRuntimeService, sourceSessionId: string): string | null {
  const conversation = getStructuredAgentSessionHost()?.deps.store.getConversation(sourceSessionId)
  if (!conversation) {
    return null
  }
  return (
    runtime.bots
      .list()
      .find(
        (bot) =>
          bot.folderWorkspaceId &&
          folderWorkspaceKey(bot.folderWorkspaceId) === conversation.location.workspaceId
      )?.id ?? null
  )
}

export function queueClosedChatReview(
  runtime: OrcaRuntimeService,
  sourceSessionId: string,
  review: () => Promise<void>
): Promise<void> {
  return runKeyedSerializedOperation(sourceQueues, sourceSessionId, async () => {
    const botId = botIdForSource(runtime, sourceSessionId)
    return botId ? runKeyedSerializedOperation(botQueues, botId, review) : review()
  })
}
