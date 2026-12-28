import { agentPromptNotSentMessage } from '../../session/agent-launch/mobile-prompted-agent-launch'
import { seedMobileCreatedChatDraft } from '../../session/native-chat/composer/drafts/mobile-created-chat-draft'

/** An agent that started without its task: a chat gets it as a draft, and the session says so either way. */
export async function keepUnsentPrompt<
  T extends { worktreeId: string; structuredTabId?: string; warning?: string }
>(
  hostId: string | undefined,
  started: T,
  prompt: string | undefined
): Promise<{ started: T; handedOver: boolean }> {
  const handedOver = await seedMobileCreatedChatDraft(
    hostId,
    started.worktreeId,
    started.structuredTabId,
    prompt
  )
  return {
    started: {
      ...started,
      warning: [agentPromptNotSentMessage(), started.warning].filter(Boolean).join(' ')
    },
    handedOver
  }
}
