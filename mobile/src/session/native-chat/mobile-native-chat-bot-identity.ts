import { createContext, useContext } from 'react'
import type { MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { WaitHostRead } from '../../../../src/shared/automations/automation-chat-row'

export type MobileNativeChatBotIdentity = {
  /** The bot whose chat this is; absent where a row names a bot it doesn't own (a group chat). */
  botId?: string
  /** The chat this identity is for; absent in a group chat. */
  sessionId?: string
  showName?: boolean
  name: string
  avatar: MobileBotAvatarSource
  /** Its waits cancelled before they ended, so their rows say so. */
  cancelledWaits?: readonly { automationId: string; at: number }[]
}

export const MobileNativeChatBotIdentityContext = createContext<MobileNativeChatBotIdentity | null>(
  null
)

/** Whether a bot owns this chat's workspace: its Home Chat or any other chat there, which the
 *  identity above leaves out unless the bot owns the chat itself. */
export const MobileNativeChatInBotChatContext = createContext(false)

/** Whether agent rows here are a bot's answers: a bot owns the workspace, or a group room's turn
 *  names its bot. As desktop's useNativeChatBotAnswers. */
export function useMobileNativeChatBotAnswers(): boolean {
  const inBotChat = useContext(MobileNativeChatInBotChatContext)
  const identity = useContext(MobileNativeChatBotIdentityContext)
  return inBotChat || identity !== null
}

/** Its host's waits still waiting, so a wait that ran or went elsewhere stops reading Waiting. Apart
 *  from the identity, so each Activity read redraws only the wait rows. */
export const MobileNativeChatBotWaitsContext = createContext<WaitHostRead | null>(null)
