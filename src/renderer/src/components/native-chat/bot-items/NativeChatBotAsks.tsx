import type { ComponentProps } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import { nativeChatPinsBotQuestions } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatPairedServerAskStack } from '../paired-server-asks/NativeChatPairedServerAskStack'
import { NativeChatPinnedBotQuestions } from './NativeChatPinnedBotQuestions'

/** What a bot's chat keeps above its message box: paired servers' asks and its own pinned questions. */
export function NativeChatBotAsks({
  bot,
  chat,
  focusComposer,
  session
}: {
  bot: Bot | null
  chat: { sessionId: string; target: RuntimeClientTarget }
  focusComposer: () => void
  session?: ComponentProps<typeof NativeChatPairedServerAskStack>['session']
}): React.JSX.Element {
  const pinned = useAppStoreKey('settings', (settings) => nativeChatPinsBotQuestions(settings))
  if (!pinned || !bot) {
    // No wrapper: the dock fits only its direct children.
    return <NativeChatPairedServerAskStack bot={bot} sessionId={chat.sessionId} session={session} />
  }
  return (
    // One scroller for both, shrinking to leave the transcript its floor. A percentage cap would
    // resolve against the dock's own content, cutting the question short over a blank band.
    <div className="scrollbar-sleek min-h-0 shrink-[4] overflow-y-auto">
      <NativeChatPairedServerAskStack
        bot={bot}
        sessionId={chat.sessionId}
        session={session}
        uncapped
      />
      <NativeChatPinnedBotQuestions bot={bot} chat={chat} focusComposer={focusComposer} />
    </div>
  )
}
