import { useEffect } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { BotItemCommentBoxHandle } from '@/components/bots/items/use-bot-item-comment-box-handle'
import { registerDictationInputOwner } from '@/components/dictation/dictation-insertion-target'
import { BotItemAnswerSentContext } from '@/components/bots/items/bot-item-answer-sent'
import { BotItemLinkOpenedContext } from '@/components/bots/items/bot-item-link-opened'
import { ActivityItemLinkBotContext } from '@/components/native-chat/markdown/native-chat-markdown-item-links'
import type { Bot } from '../../../../../shared/bot-types'
import { typeIntoBotItemComment } from '@/components/bots/items/bot-item-comment-typing'

export function ActivityInboxBotItemPopoverPane({
  bot,
  paneRef,
  commentRef,
  canOpenInBot,
  onClose,
  onOpenInBot,
  children
}: {
  bot: Bot
  paneRef: React.RefObject<HTMLDivElement | null>
  commentRef: React.RefObject<BotItemCommentBoxHandle | null>
  canOpenInBot: boolean
  onClose: () => void
  onOpenInBot: () => void
  children: (commentRef: React.RefObject<BotItemCommentBoxHandle | null>) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const openShortcutHint =
    getShortcutPlatform() === 'darwin'
      ? t('activityInbox.openInBotMacHint', 'Open in bot (⌘-click)')
      : t('activityInbox.openInBotOtherHint', 'Open in bot (Ctrl-click)')

  useEffect(() => {
    const pane = paneRef.current
    return pane
      ? registerDictationInputOwner(pane, { focusInput: () => commentRef.current?.focus() })
      : undefined
  }, [paneRef, commentRef])

  return (
    <div
      ref={paneRef}
      data-bot-item-pane=""
      tabIndex={-1}
      className="@container/item-pane flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') {
          typeIntoBotItemComment(event, paneRef.current, commentRef.current)
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {bot.name}
        </span>
        {offline ? (
          <span className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('bots.offline', 'Offline')}
          </span>
        ) : null}
        {canOpenInBot ? (
          <Button variant="ghost-muted" size="xs" onClick={onOpenInBot} title={openShortcutHint}>
            <span>{t('activityInbox.openInBot', 'Open in bot')}</span>
            <ExternalLink className="size-3" aria-hidden />
          </Button>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onClick={onClose}
          aria-label={t('common.close', 'Close')}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <fieldset disabled={offline} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Sending an answer or opening a link closes the popover and returns focus to its row when idle. */}
        <BotItemAnswerSentContext value={onClose}>
          <BotItemLinkOpenedContext value={onClose}>
            <ActivityItemLinkBotContext value={bot}>
              {children(commentRef)}
            </ActivityItemLinkBotContext>
          </BotItemLinkOpenedContext>
        </BotItemAnswerSentContext>
      </fieldset>
    </div>
  )
}
