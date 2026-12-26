import { readFile } from 'node:fs/promises'
import type { CloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import { isCloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  cloudChatThreadPath,
  cloudChatThreadsDirectory,
  parseCloudChatThread
} from '../bridge/cloud-chat-thread'
import type { CloudChatTurnEnd } from '../bridge/cloud-chat-turn'
import { claudeCloudSessionUrl, isClaudeCloudSessionId } from '../claude/claude-cloud-session-id'
import { isFileMissing } from '../../../shared/errors/errno-code'

/** The page of a cloud conversation; null where the vendor's CLI never names one. */
const THREAD_URL: Record<CloudChatAgent, ((threadId: string) => string | null) | null> = {
  'claude-cloud': (threadId) =>
    isClaudeCloudSessionId(threadId) ? claudeCloudSessionUrl(threadId) : null,
  'codex-cloud': null
}

export type CloudChatThreadFacts = { url: string | null; end: CloudChatTurnEnd | null }

/** What a cloud chat's bridge last wrote down about its conversation. */
export async function readCloudChatThread(
  { deps }: { deps: Pick<StructuredAgentSessionHost['deps'], 'journalDatabase' | 'store'> },
  sessionId: string
): Promise<CloudChatThreadFacts> {
  const none = { url: null, end: null }
  const record = deps.store.getRecord(sessionId)
  const nativeId = record?.providerHandleChain.at(-1)?.handle.nativeId
  if (!record || !nativeId || !isCloudChatAgent(record.provider)) {
    return none
  }
  try {
    const directory = cloudChatThreadsDirectory(deps.journalDatabase.stateDirectory)
    const path = cloudChatThreadPath(directory, nativeId)
    if (!path) {
      return none
    }
    const { threadId, end } = parseCloudChatThread(await readFile(path, 'utf8'))
    return { url: threadId && (THREAD_URL[record.provider]?.(threadId) ?? null), end }
  } catch (error) {
    if (!isFileMissing(error)) {
      console.warn('[cloud-chat] could not read a cloud conversation', error)
    }
    return none
  }
}
