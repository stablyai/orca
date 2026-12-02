import type { BrowserWindow } from 'electron'

import type {
  ChatDraftProbeReply,
  ChatDraftVerdict
} from '../../../shared/agent-conversations/agent-chat-draft-probe'
import { requestRendererReply } from './renderer-reply-request'

const CHAT_DRAFT_PROBE_TIMEOUT_MS = 5_000

/** Asks the window, which owns the composer drafts, whether a chat tab holds unsent input. */
export async function requestChatDraftProbeFromRenderer(
  mainWindow: BrowserWindow,
  sessionId: string,
  tabIds: readonly string[]
): Promise<ChatDraftVerdict> {
  const reply = await requestRendererReply<ChatDraftProbeReply>(mainWindow, {
    requestChannel: 'ui:probeChatDraft',
    replyChannel: 'ui:chatDraftProbeReply',
    payload: { sessionId, tabIds: [...tabIds] },
    timeoutMs: CHAT_DRAFT_PROBE_TIMEOUT_MS,
    timeoutError: 'chat_draft_probe_timeout'
  })
  if ('error' in reply) {
    throw new Error(reply.error)
  }
  return reply.verdict
}
