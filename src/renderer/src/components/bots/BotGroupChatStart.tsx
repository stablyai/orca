import { useCallback, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupSingleRecipient } from '../../../../shared/bots/bot-group-mentions'
import { subscribeToNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { botGroupPendingPostMessage } from './bot-group-pending-post'
import { nativeChatUploadDeliveryNotice } from '../native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import type { NativeChatComposerRoom } from '../native-chat/composer/native-chat-composer-types'

export function BotGroupStart({
  room,
  group,
  bots,
  scope,
  focus
}: {
  room: NativeChatComposerRoom | undefined
  group: BotGroup
  bots: readonly Bot[]
  scope: string
  focus: () => void
}): React.JSX.Element {
  const subscribe = useCallback(
    (notify: () => void) => subscribeToNativeChatComposerDraft(scope, notify),
    [scope]
  )
  const empty = useSyncExternalStore(subscribe, () => readNativeChatDraftCache(scope) === '')
  const t = useTranslate()
  const choices =
    empty && room
      ? room.mentions
          .slice(0, 4)
          .filter(
            (bot) => bot.recentKey && botGroupSingleRecipient(`@${bot.name} `, group, bots) !== null
          )
      : []
  return (
    <div className="@container/group-start text-sm">
      <div className="space-y-4 py-12 text-center @max-[21em]/group-start:py-1 [@container(height<26rem)]:py-1">
        <h2 className="font-medium wrap-anywhere">{group.name}</h2>
        <p className="text-pretty text-chat-foreground-faint [overflow-wrap:anywhere] @max-[21em]/group-start:text-xs">
          {t(
            'bots.groups.startAConversationWithThisGroupMentionBots',
            'Start a conversation with this group. Mention bots with @Name or @everyone.'
          )}
        </p>
        {choices.length ? (
          <div className="flex flex-wrap justify-center gap-2 [@container(height<24rem)]:hidden">
            {choices.map(({ recentKey, name, icon }) => (
              <Button
                key={recentKey}
                variant="outline"
                size="xs"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                onClick={() => {
                  if (!readNativeChatDraftCache(scope)) {
                    writeNativeChatDraftCache(scope, `@${name} `)
                  }
                  focus()
                }}
              >
                {icon}
                <span className="min-w-0 [overflow-wrap:anywhere]">@{name}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function BotGroupPendingPostRow({
  pendingRow,
  roomContext,
  scrollMessageToTop,
  retryPendingPost,
  discardPendingPost
}: {
  pendingRow: Parameters<typeof botGroupPendingPostMessage>[0] & {
    upload?: Parameters<typeof nativeChatUploadDeliveryNotice>[0]['uploadState']
    stalled?: boolean
  }
  roomContext: { runtimeContext: Parameters<typeof MessageRow>[0]['runtimeContext'] } | null
  scrollMessageToTop: (row: HTMLElement, edge?: 'start' | 'end', inset?: number) => void
  retryPendingPost: () => void
  discardPendingPost: () => void
}): React.JSX.Element {
  return (
    <MessageRow
      message={botGroupPendingPostMessage(pendingRow)}
      expandSignal={false}
      structuredAttachments
      runtimeContext={roomContext?.runtimeContext ?? null}
      onScrollMessageToTop={scrollMessageToTop}
      deliveryNotice={
        nativeChatUploadDeliveryNotice({
          uploadState: pendingRow.upload,
          stalled: pendingRow.stalled,
          onRetry: retryPendingPost,
          onDismiss: discardPendingPost
        }) ?? { sending: true }
      }
    />
  )
}
