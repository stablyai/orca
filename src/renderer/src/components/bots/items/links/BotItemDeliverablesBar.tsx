// Top-of-item Deliverables bar for completed items: surfaces linked bot-folder files and the latest
// comment's `--file` attachments right under the sticky header with a one-click Open action.
// Strictly bounded (1 primary row + at most 1 inline chip line + `+N` overflow popover) so many files
// never consume the item viewport or obscure Activity.
import { ArrowUpRight } from 'lucide-react'
import { useContext, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import {
  botItemDeliverables,
  botItemDeliverablesSlice,
  type BotItemDeliverable
} from '#shared/bots/items/bot-item-deliverables'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { createNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { isChatAttachmentStorePath } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { nativeChatFileLinkBadge } from '#shared/native-chat/file-access/file-link-kind'
import { useNativeChatExplicitFileOpener } from '@/components/native-chat/links/actions/use-native-chat-file-link-click'
import { FileLinkTypeBadge, FileLinkTypeIcon } from '@/components/native-chat/links/FileLinkTypeCue'
import { NativeChatAttachmentOpener } from '@/components/native-chat/media/text/NativeChatTextAttachments'
import { openBotItemDeliverableDirect } from '../opening/bot-item-deliverable-open'
import { BOT_ITEM_GUTTER } from '../bot-item-gutter'
import { useBotItemOffline } from '../bot-item-offline-context'
import { useBotItemFileContext } from './bot-item-link-context'
import { useBotItemLinkOpened } from './bot-item-link-opened'
import { useChipsThatFit } from './use-bot-item-chips-that-fit'

function DeliverablesOverflowPopover({
  deliverables,
  hiddenCount,
  offline,
  open,
  onOpenChange,
  canOpen,
  onOpenDeliverable
}: {
  deliverables: readonly BotItemDeliverable[]
  hiddenCount: number
  offline: boolean
  open: boolean
  onOpenChange: (next: boolean) => void
  canOpen: (entry: BotItemDeliverable) => boolean
  onOpenDeliverable: (entry: BotItemDeliverable) => void
}): React.JSX.Element {
  const t = useTranslate()
  const overflowListRef = useRef<HTMLDivElement | null>(null)
  return (
    <Popover open={!offline && open} onOpenChange={(next) => onOpenChange(!offline && next)}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={offline}
          aria-label={t('bots.items.deliverables.moreCount', '{{count}} more deliverables', {
            count: hiddenCount
          })}
          className="shrink-0"
        >
          <span className="tabular-nums">+{hiddenCount}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80"
        wheelScroll
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          overflowListRef.current?.focus()
        }}
      >
        <fieldset disabled={offline} className="contents">
          <div
            ref={overflowListRef}
            tabIndex={-1}
            className="scrollbar-sleek flex max-h-60 flex-col gap-0.5 overflow-y-auto p-1 outline-none"
          >
            {deliverables.map((entry) => (
              <button
                key={entry.key}
                type="button"
                disabled={!canOpen(entry)}
                title={entry.path}
                onClick={() => {
                  onOpenChange(false)
                  onOpenDeliverable(entry)
                }}
                className="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:hover:bg-transparent"
              >
                <FileLinkTypeIcon kind={entry.kind} className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                <FileLinkTypeBadge kind={entry.kind} />
              </button>
            ))}
          </div>
        </fieldset>
      </PopoverContent>
    </Popover>
  )
}

export function BotItemDeliverablesBar({
  bot,
  item,
  events
}: {
  bot: Bot
  item: BotItem
  events: readonly BotItemEvent[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const fileContext = useBotItemFileContext(bot)
  const explicitOpener = useNativeChatExplicitFileOpener(fileContext?.fileLinkContext ?? null)
  const openAttachment = useContext(NativeChatAttachmentOpener)
  const onLinkOpened = useBotItemLinkOpened()
  const [overflowOpen, setOverflowOpen] = useState(false)
  if (offline && overflowOpen) {
    setOverflowOpen(false)
  }
  const secondaryListRef = useRef<HTMLUListElement | null>(null)
  const fallbackLabel = t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  const deliverables = useMemo(
    () => (item.status === 'done' ? botItemDeliverables(item.links, events, fallbackLabel) : []),
    [events, fallbackLabel, item.links, item.status]
  )
  const slice = useMemo(() => botItemDeliverablesSlice(deliverables), [deliverables])
  const inlineSecondary = slice?.inlineSecondary ?? []
  const measured = useChipsThatFit(secondaryListRef, inlineSecondary)

  if (!slice) {
    return null
  }

  const canOpen = (entry: BotItemDeliverable): boolean => {
    if (offline) {
      return false
    }
    if (entry.source === 'link') {
      return Boolean(fileContext)
    }
    if (!isChatAttachmentStorePath(entry.path)) {
      return false
    }
    return Boolean(explicitOpener || openAttachment?.canOpen(entry.path))
  }

  const openDeliverable = (entry: BotItemDeliverable): void => {
    if (offline) {
      return
    }
    if (entry.source === 'link') {
      if (fileContext && openBotItemDeliverableDirect(entry.path, fileContext)) {
        onLinkOpened?.()
      }
      return
    }
    if (!isChatAttachmentStorePath(entry.path)) {
      return
    }
    if (explicitOpener) {
      const href = createNativeChatFileHref(entry.path, 'literal')
      explicitOpener.open(href, { destination: explicitOpener.destinationFor(href) })
      onLinkOpened?.()
      return
    }
    if (openAttachment?.canOpen(entry.path)) {
      openAttachment.open(entry.path)
    }
  }

  const { primary, secondaryTotal } = slice
  const shown = measured ?? inlineSecondary.length
  const hiddenCount = Math.max(0, secondaryTotal - shown)
  const primaryBadge = nativeChatFileLinkBadge(primary.kind)
  const primaryDisabled = !canOpen(primary)

  return (
    <section
      aria-label={t('bots.items.deliverables.heading', 'Deliverables')}
      data-bot-item-deliverables=""
      className={cn(
        'border-b border-border/60 bg-muted/35 py-1.5 [container-type:inline-size]',
        BOT_ITEM_GUTTER
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t('bots.items.deliverables.heading', 'Deliverables')}
        </span>
        {deliverables.length > 1 ? (
          <span className="text-2xs tabular-nums text-muted-foreground">{deliverables.length}</span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-2 py-1">
        <button
          type="button"
          disabled={primaryDisabled}
          title={primaryBadge ? `${primary.name} · ${primaryBadge}` : primary.name}
          onClick={() => openDeliverable(primary)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-xs font-medium text-foreground outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground"
        >
          <FileLinkTypeIcon kind={primary.kind} className="size-3.5 text-muted-foreground" />
          <span className="min-w-0 truncate">{primary.name}</span>
          <FileLinkTypeBadge kind={primary.kind} />
        </button>
        <Button
          type="button"
          variant="default"
          size="xs"
          disabled={primaryDisabled}
          aria-label={t('bots.items.deliverables.openFile', 'Open {{name}}', {
            name: primary.name
          })}
          onClick={() => openDeliverable(primary)}
          className="shrink-0"
        >
          <span>{t('bots.items.deliverables.open', 'Open')}</span>
          <ArrowUpRight aria-hidden="true" className="size-3" />
        </Button>
      </div>
      {inlineSecondary.length > 0 ? (
        <div className="mt-1 flex min-w-0 items-center gap-1">
          <ul
            ref={secondaryListRef}
            aria-label={t('bots.items.deliverables.more', 'More deliverables')}
            className="relative flex max-h-6 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden"
          >
            {inlineSecondary.map((entry, index) => {
              const badge = nativeChatFileLinkBadge(entry.kind)
              const clipped = index >= shown
              return (
                <li
                  key={entry.key}
                  inert={clipped}
                  aria-hidden={clipped || undefined}
                  className="flex min-w-0 max-w-full"
                >
                  <button
                    type="button"
                    disabled={!canOpen(entry)}
                    title={badge ? `${entry.name} · ${badge}` : entry.name}
                    onClick={() => openDeliverable(entry)}
                    className="inline-flex h-6 min-w-0 max-w-44 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:hover:bg-background"
                  >
                    <FileLinkTypeIcon kind={entry.kind} className="text-muted-foreground" />
                    <span className="min-w-0 truncate">{entry.name}</span>
                    <FileLinkTypeBadge kind={entry.kind} />
                  </button>
                </li>
              )
            })}
          </ul>
          {hiddenCount > 0 ? (
            <DeliverablesOverflowPopover
              deliverables={deliverables}
              hiddenCount={hiddenCount}
              offline={offline}
              open={overflowOpen}
              onOpenChange={setOverflowOpen}
              canOpen={canOpen}
              onOpenDeliverable={openDeliverable}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
