import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { nativeChatPinsBotQuestions } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { NativeChatPairedServerAskStack } from '../paired-server-asks/NativeChatPairedServerAskStack'
import { NativeChatPinnedBotQuestions } from './NativeChatPinnedBotQuestions'

/** What a bot's chat keeps above its message box: paired servers' asks and its own pinned questions. */
export function NativeChatBotAsks({
  bot,
  chat,
  focusComposer
}: {
  bot: Bot | null
  chat: { sessionId: string; target: RuntimeClientTarget }
  focusComposer: () => void
}): React.JSX.Element {
  const pinned = useAppStore((state) => nativeChatPinsBotQuestions(state.settings))
  // An unreachable or stopped host takes no answer, so no question is offered.
  const down = useNativeChatHostOutage(chat.target) !== null
  const shared = pinned && bot !== null
  return (
    // With pinning on, one cap and scroll for both, so together they never take most of a short pane.
    <div
      className={
        shared ? 'scrollbar-sleek max-h-1/2 min-h-0 shrink-[4] overflow-y-auto' : 'contents'
      }
    >
      <NativeChatPairedServerAskStack bot={bot} sessionId={chat.sessionId} uncapped={shared} />
      <NativeChatPinnedBotQuestions
        bot={bot}
        sessionId={chat.sessionId}
        down={down}
        focusComposer={focusComposer}
      />
    </div>
  )
}
