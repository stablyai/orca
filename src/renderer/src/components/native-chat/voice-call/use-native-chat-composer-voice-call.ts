import type { RefObject } from 'react'
import { useBotForWorkspace } from '../../bots/bot-workspace'
import { useNativeChatTabOwnerWorktreeId } from '../pane/ownership/use-native-chat-tab-owner'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { useBotVoiceCall, type BotVoiceCall } from './use-bot-voice-call'

const NO_MESSAGES: readonly NativeChatMessage[] = []
const refuse = (): Promise<boolean> => Promise.resolve(false)

/** A composer's voice call: offered only in a bot's chats, and only where the system has voices to speak with. */
export function useNativeChatComposerVoiceCall({
  tabId,
  messages,
  isWorking,
  textareaRef,
  send
}: {
  tabId: string | undefined
  messages: readonly NativeChatMessage[] | undefined
  isWorking: boolean
  textareaRef: RefObject<NativeChatComposerInput | null>
  send: ((words: string) => Promise<boolean>) | undefined
}): BotVoiceCall | null {
  const bot = useBotForWorkspace(useNativeChatTabOwnerWorktreeId(tabId ?? ''))
  const call = useBotVoiceCall({
    messages: messages ?? NO_MESSAGES,
    isWorking,
    textareaRef,
    send: send ?? refuse
  })
  const offered = bot !== null && messages !== undefined && send !== undefined && !call.unavailable
  // A call already on keeps its bar so it can be ended even if the chat stops offering calls.
  return offered || call.phase !== 'off' ? call : null
}
