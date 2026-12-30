// The page a shared agent shows while a click on it waits for its host to list it: the chat's own
// loading cue. A view only; the agent's real page replaces it once it opens.
import { NativeChatLoadingCue } from '@/components/native-chat/host-access/NativeChatLoadingCue'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'

export function SharedBotPendingPage(): React.JSX.Element | null {
  return useSharedBotPendingBot() ? (
    <div className="absolute inset-0 z-[5] bg-background" data-shared-bot-pending-page="">
      <NativeChatLoadingCue />
    </div>
  ) : null
}
