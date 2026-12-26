import type { CloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import { isCloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { CloudChatThreadStore, cloudChatThreadsDirectory } from '../bridge/cloud-chat-thread-store'
import type { CloudChatTurnEnd } from '../bridge/cloud-chat-turn'
import { claudeCloudSessionUrl, isClaudeCloudSessionId } from '../claude/claude-cloud-session-id'

/** The page of a cloud conversation; null where the vendor's CLI never names one. */
const THREAD_URL: Record<CloudChatAgent, ((threadId: string) => string | null) | null> = {
  'claude-cloud': (threadId) =>
    isClaudeCloudSessionId(threadId) ? claudeCloudSessionUrl(threadId) : null,
  'codex-cloud': null
}

export type CloudChatThreadFacts = { url: string | null; end: CloudChatTurnEnd | null }

/** What a cloud chat's bridge last wrote down about its conversation. */
export function readCloudChatThread(
  { deps }: { deps: Pick<StructuredAgentSessionHost['deps'], 'journalDatabase' | 'store'> },
  sessionId: string
): CloudChatThreadFacts {
  const none = { url: null, end: null }
  const record = deps.store.getRecord(sessionId)
  const nativeId = record?.providerHandleChain.at(-1)?.handle.nativeId
  if (!record || !nativeId || !isCloudChatAgent(record.provider)) {
    return none
  }
  try {
    const directory = cloudChatThreadsDirectory(deps.journalDatabase.stateDirectory)
    const thread = new CloudChatThreadStore(directory).read(nativeId)
    return thread
      ? {
          url: thread.threadId && (THREAD_URL[record.provider]?.(thread.threadId) ?? null),
          end: thread.end
        }
      : none
  } catch (error) {
    console.warn('[cloud-chat] could not read a cloud conversation', error)
    return none
  }
}
