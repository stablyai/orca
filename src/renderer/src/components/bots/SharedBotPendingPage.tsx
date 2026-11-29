// The page a shared agent shows while a click on it waits for its host to list it: the chat's own
// loading cue. A view only; the agent's real page replaces it once it opens.
import { NativeChatLoadingCue } from '@/components/native-chat/host-access/NativeChatLoadingCue'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import type { Bot } from '../../../../shared/bot-types'

export function SharedBotPendingPage(): React.JSX.Element | null {
  const bot = useSharedBotPendingBot()
  return bot ? <PendingPage bot={bot} /> : null
}

function PendingPage({ bot }: { bot: Bot }): React.JSX.Element {
  // A host that can't be reached says so in the panel's header; nothing loads here meanwhile.
  const down = useBotHostDown(bot.hostId)
  return (
    <div className="absolute inset-0 z-[5] bg-background" data-shared-bot-pending-page="">
      {down === 'offline' ? null : <NativeChatLoadingCue />}
    </div>
  )
}
