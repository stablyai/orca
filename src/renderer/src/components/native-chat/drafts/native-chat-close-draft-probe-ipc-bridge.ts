import type { ChatDraftProbeReply } from '../../../../../shared/agent-conversations/agent-chat-draft-probe'
import { probeNativeChatCloseDraft } from './native-chat-close-draft-probe'

/** Main holds the close open until this answers, so a throw still replies with an error, never silence. */
export function registerChatDraftProbeIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onProbeChatDraft(({ requestId, sessionId, tabIds }) => {
      let reply: ChatDraftProbeReply
      try {
        reply = { requestId, verdict: probeNativeChatCloseDraft(sessionId, tabIds) }
      } catch (error) {
        reply = {
          requestId,
          error: error instanceof Error ? error.message : 'chat_draft_probe_failed'
        }
      }
      window.api.ui.replyChatDraftProbe(reply)
    })
  )
}
