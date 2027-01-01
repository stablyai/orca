import { translate } from '../../i18n/mobile-i18n'
import { agentPromptNotSentMessage } from '../../session/agent-launch/mobile-prompted-agent-launch'
import { seedLauncherChatDraft } from './seed-launcher-chat-draft'

/** An undelivered task stays in the launcher unless a chat took it as a draft. */
export async function keepUnsentPrompt<
  T extends { worktreeId: string; structuredTabId?: string; warning?: string }
>(
  hostId: string | undefined,
  started: T,
  prompt: string | undefined
): Promise<{ started: T; handedOver: boolean }> {
  const handedOver = await seedLauncherChatDraft(
    hostId,
    started.worktreeId,
    started.structuredTabId,
    prompt
  )
  const notice = handedOver
    ? agentPromptNotSentMessage()
    : translate(
        'newWorkspace.launcher.taskNotSent',
        'The task wasn’t sent. Reopen New workspace to find your draft.'
      )
  return {
    started: {
      ...started,
      warning: [notice, started.warning].filter(Boolean).join(' ')
    },
    handedOver
  }
}
