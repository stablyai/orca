// A bot chat's paging, the same in the sidebar and the Activity panel, and the panel row's end.
import { Fragment } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { chatFoldSummary } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotSidebarChatTrailing } from '../../../../../shared/bots/sidebar/bot-sidebar-tree'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { flashChatPaneRim } from '@/lib/pane-manager/pane-focus/focused-pane-rim-flash'
import { appStoreActions } from '@/store/actions'

/** A chat row's fold toggle, and a flash of its pane for a press on the row of the chat already in
 *  front. Whether the chat is in front comes from its list's one front-tab read, not from the row. */
export function useBotChatPress(
  bot: Pick<Bot, 'hostId' | 'id'>,
  chatId: string
): {
  toggle: (open: boolean) => void
  highlight: () => void
} {
  const setBotChatFold = appStoreActions.setBotChatFold
  return {
    toggle: (open) => setBotChatFold(bot.hostId, bot.id, chatId, open ? 'folded' : 'open'),
    highlight: () => {
      const tab = selectFrontTab(useAppStore.getState())
      if (tab?.contentType === 'agent-session' && tab.entityId === chatId) {
        flashChatPaneRim(tab.id)
      }
    }
  }
}

/** What a sidebar chat row says in its time spot. */
export function botChatTrailingText(
  t: Translate,
  trailing: BotSidebarChatTrailing | null,
  intlLocale: string,
  now: number
): string | null {
  return !trailing
    ? null
    : trailing.kind === 'summary'
      ? chatFoldSummary(t, trailing.counts)
      : formatUiShortTimeAgo(trailing.at, intlLocale, now)
}

/** Hides what a row's ⋯ replaces, on exactly the hover, focus and open that show the ⋯. The ⋯ and
 *  the hidden text sit in one `group/chat-end`. */
const MENU_TAKES_PLACE =
  'group-hover/bot-chat:invisible group-has-[[data-chat-menu]:focus-within]/chat-end:invisible group-has-[[data-state=open]]/chat-end:invisible'

const END_TEXT = 'min-w-0 truncate text-3xs whitespace-nowrap text-muted-foreground tabular-nums'

/** The menu replaces the time on hover. Rows using this carry `group/bot-chat`. */
export function BotChatRowEnd({
  text,
  fold,
  menu,
  className
}: {
  text: string | null
  /** Null for a chat with nothing under it. */
  fold: { open: boolean; name: string; onToggle: () => void } | null
  /** Null for a row with no menu, whose text then stays on hover. */
  menu: React.ReactNode
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      className={cn(
        'group/chat-end pointer-events-none relative flex min-w-0 shrink-0 items-center justify-end',
        className
      )}
    >
      {text || menu ? (
        <span className="relative flex min-w-6 justify-center">
          <span className={cn(END_TEXT, menu && MENU_TAKES_PLACE)}>{text}</span>
          {menu ? (
            <span className="pointer-events-auto absolute top-1/2 right-0 -translate-y-1/2">
              {menu}
            </span>
          ) : null}
        </span>
      ) : null}
      {fold ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-on-accent-inset"
          aria-expanded={fold.open}
          aria-label={
            fold.open
              ? t('bots.chats.fold', 'Fold {{name}}', { name: fold.name })
              : t('bots.chats.unfold', 'Unfold {{name}}', { name: fold.name })
          }
          className="pointer-events-auto"
          onClick={(event) => {
            event.stopPropagation()
            fold.onToggle()
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <ChevronDown className={cn('size-3.5', !fold.open && '-rotate-90')} />
        </Button>
      ) : null}
    </span>
  )
}

/** A list's paging, all in one spot on the left: "Show N more · Show fewer". */
export function BotChatPaging({
  more,
  onFewer,
  busy = false,
  description,
  className
}: {
  more: readonly { label: string; onClick: () => void }[]
  /** Set once a step is open. */
  onFewer: (() => void) | null
  /** The next step is being read. */
  busy?: boolean
  /** The list's name for a screen reader, where several show. */
  description?: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const links = onFewer
    ? [...more, { label: t('bots.chats.showFewer', 'Show fewer'), onClick: onFewer }]
    : more
  if (links.length === 0) {
    return null
  }
  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-1 text-2xs text-muted-foreground',
        className
      )}
    >
      {links.map((link, index) => (
        // The first link stays as its label changes with each step, and keeps its focus.
        <Fragment key={index === 0 ? 'first' : link.label}>
          {index > 0 ? <span aria-hidden>·</span> : null}
          <button
            type="button"
            aria-description={description}
            aria-disabled={(busy && index < more.length) || undefined}
            className="cursor-pointer rounded-sm whitespace-nowrap outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
            onClick={(event) => {
              if (link.onClick === onFewer) {
                // Show fewer may leave the row; its first link stays and keeps focus.
                event.currentTarget.parentElement
                  ?.querySelector('button')
                  ?.focus({ preventScroll: true })
              }
              link.onClick()
            }}
          >
            {link.label}
          </button>
        </Fragment>
      ))}
    </div>
  )
}
