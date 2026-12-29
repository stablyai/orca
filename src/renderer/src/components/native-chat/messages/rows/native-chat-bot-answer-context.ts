import { createContext, useContext } from 'react'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

/** Agent rows here are a bot's answers where no bot owns the workspace: a group room's member
 *  turns, whose workspace is the room's home. */
export const NativeChatBotAnswerContext = createContext(false)

/** Whether agent rows here are a bot's answers: a bot owns the workspace, or a group room says so. */
export function useNativeChatBotAnswers(): boolean {
  const inBotChat = useNativeChatInBotChat()
  return useContext(NativeChatBotAnswerContext) || inBotChat
}

/** Whether this is one of a bot's own chats (its Home Chat or another in its workspace), not a room. */
export function useNativeChatInBotChat(): boolean {
  return useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null) !== null
}
