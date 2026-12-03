import { createContext, useContext } from 'react'
import { useBotForWorkspace } from '../../../bots/bot-workspace'
import { useNativeChatVisualOwner } from '../../media/visuals/native-chat-visual-owner'

/** Agent rows here are a bot's answers where no bot owns the workspace: a group room's member
 *  turns, whose workspace is the room's home. */
export const NativeChatBotAnswerContext = createContext(false)

/** Whether agent rows here are a bot's answers: a bot owns the workspace, or a group room says so. */
export function useNativeChatBotAnswers(): boolean {
  const inBotHome = useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null) !== null
  return useContext(NativeChatBotAnswerContext) || inBotHome
}
