import type { BrowserWindow } from 'electron'
import type {
  ChatDraftProbeReply,
  ChatDraftVerdict
} from '../../../shared/agent-conversations/agent-chat-draft-probe'
import { requestRendererReply } from './renderer-reply-request'

const CHAT_DRAFT_PROBE_TIMEOUT_MS = 5_000

async function requestChatDraftProbeFromRenderer(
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

/** Any full window can show the chat and hold its unsent input, so only a 'clean' from all of them counts. */
export async function requestChatDraftProbeFromWindows(
  windows: readonly BrowserWindow[],
  sessionId: string,
  tabIds: readonly string[]
): Promise<ChatDraftVerdict> {
  if (windows.length === 0) {
    throw new Error('renderer_unavailable')
  }
  const verdicts = await Promise.all(
    windows.map((window) => requestChatDraftProbeFromRenderer(window, sessionId, tabIds))
  )
  return verdicts.find((verdict) => verdict !== 'clean') ?? 'clean'
}
