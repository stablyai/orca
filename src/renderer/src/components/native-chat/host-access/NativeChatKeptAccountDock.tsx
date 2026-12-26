import { useContext, useMemo } from 'react'
import { KeptAccountWords } from '@/components/provider-accounts/KeptAccountWords'
import {
  NativeChatDockJoinedCardFrame,
  NativeChatDockJoinedCardContext
} from '../pane/dock/native-chat-dock-joined-card'
import { NativeChatUsageLimitActionsProvider } from '../usage/NativeChatUsageLimitActions'
import type { KeptChat } from './use-kept-chat-account'

/** The chat's dock, with its account's line where the usage-limit card would be. */
export function NativeChatKeptAccountDock({
  kept,
  children,
  ...dock
}: Parameters<typeof NativeChatUsageLimitActionsProvider>[0] & { kept: KeptChat }) {
  const { account } = kept
  const card = account ? (
    <NativeChatDockJoinedCardFrame>
      <div className="flex min-h-8 min-w-0 items-center gap-2 py-[3px] pr-2.5 pl-3.5">
        <KeptAccountWords
          account={account}
          target={dock.pane.target}
          place="chat"
          busy={kept.sending}
          onUse={kept.send}
        />
      </div>
    </NativeChatDockJoinedCardFrame>
  ) : null
  return (
    <NativeChatUsageLimitActionsProvider {...dock}>
      <JoinedCard card={card}>{children}</JoinedCard>
    </NativeChatUsageLimitActionsProvider>
  )
}

function JoinedCard({ card, children }: { card: React.ReactNode; children: React.ReactNode }) {
  const joined = useContext(NativeChatDockJoinedCardContext)
  const value = useMemo(
    () => (joined && card ? { target: joined.target, card } : joined),
    [joined, card]
  )
  return <NativeChatDockJoinedCardContext value={value}>{children}</NativeChatDockJoinedCardContext>
}
