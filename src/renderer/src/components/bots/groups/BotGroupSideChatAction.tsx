import { Loader2, MessageSquarePlus } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  nativeChatLatestForkItemId,
  type NativeChatForkSupport
} from '#shared/native-chat/transcript/turns/native-chat-fork-offer'
import type { NativeChatForkSurface } from '@/components/native-chat/messages/actions/use-native-chat-fork'

type SideChatSource = Omit<
  Pick<
    NativeChatForkSurface,
    | 'contextFloorSequence'
    | 'forkableItemIds'
    | 'inheritedThroughSequence'
    | 'latestTurnForkableItemIds'
    | 'pendingItemId'
    | 'request'
    | 'support'
  >,
  'support'
> & { support: NativeChatForkSupport }

/** Opens a side chat from one finished room reply, keeping the member's context. */
export function BotGroupSideChatAction({
  botName,
  items,
  ready,
  sideChat
}: {
  botName: string
  items: readonly AgentJournalRenderItem[]
  ready: boolean
  sideChat?: SideChatSource
}): React.JSX.Element | null {
  const t = useTranslate()
  const itemId = useMemo(
    () =>
      sideChat && ready
        ? (nativeChatLatestForkItemId(items, {
            contextFloorSequence: sideChat.contextFloorSequence,
            forkableItemIds: sideChat.forkableItemIds
          }) ?? null)
        : null,
    [items, ready, sideChat]
  )
  const reply = itemId ? items.find((item) => item.itemId === itemId) : undefined
  const canFork =
    !sideChat ||
    sideChat.support.kind !== 'known' ||
    sideChat.support.fork !== 'tip' ||
    (itemId !== null && sideChat.latestTurnForkableItemIds.has(itemId)) ||
    (sideChat.support.inheritedOriginal === true &&
      reply !== undefined &&
      reply.sequence <= (sideChat.inheritedThroughSequence ?? 0))
  if (!sideChat || sideChat.support.kind === 'none' || !itemId || !canFork) {
    return null
  }
  const disabledReason =
    sideChat.pendingItemId !== null
      ? t('components.native-chat.fork.pending', 'Forking this chat…')
      : sideChat.support.kind === 'unknown'
        ? t(
            'components.native-chat.sideChat.notReady',
            'Side chats are not ready yet. Try again in a moment.'
          )
        : null
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      disabled={disabledReason !== null}
      aria-label={`${t('components.native-chat.sideChat.pill', 'Side chat')} · ${botName}`}
      title={
        disabledReason ??
        t(
          'components.native-chat.sideChat.description',
          'Ask a side question in a fork beside this chat'
        )
      }
      onClick={() => void sideChat.request(itemId, {})}
    >
      {sideChat.pendingItemId === itemId ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <MessageSquarePlus className="size-3.5" />
      )}
    </Button>
  )
}
