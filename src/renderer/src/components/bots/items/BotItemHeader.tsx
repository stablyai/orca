// The open item's top: number and title, when it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { useRef, useState } from 'react'
import { AlarmClock, Check, ChevronDown, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_LIMITS,
  botItemPickerStatuses,
  formatBotItemNumber,
  isBotItemSnoozed,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/items/bot-items'
import { BotItemLinkChips } from './links/BotItemLinkChips'
import { BotItemStatusIcon } from './status/BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './status/BotItemSnooze'
import { formatBotItemSnoozeTime } from './status/bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './status/bot-item-status-name'
import { botHostTakes } from '../hosts/bot-host-capability'
import { botErrorMessage } from '../core/bot-presentation'
import {
  BOTS_ITEM_EDIT_RUNTIME_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { toast } from 'sonner'
import { renameBotItem } from './list/bot-item-bulk-writes'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { useBotItemOffline } from './bot-item-offline-context'

export function BotItemHeader({
  bot,
  item,
  chatTitle,
  deleted,
  onStatus,
  snoozing,
  headerRef
}: {
  bot: Bot
  item: BotItem
  chatTitle: string
  /** Gone from the host: its status can no longer change. */
  deleted: boolean
  onStatus: (to: BotItemStatus) => void
  snoozing: BotItemSnoozing
  /** The header's element: its scroller keeps what Tab reaches clear of it (useScrollPaddingBelow). */
  headerRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const now = useNow(60_000)
  const snoozed = isBotItemSnoozed(item, now)
  const canEditTitle = !deleted && botHostTakes(bot, BOTS_ITEM_EDIT_RUNTIME_CAPABILITY)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(item.title)
  const [titleSaving, setTitleSaving] = useState(false)
  const [pendingEdit, setPendingEdit] = useState<Pick<BotItem, 'uid' | 'title' | 'version'> | null>(
    null
  )
  const titleSaveInFlightRef = useRef(false)
  const titleCancelledRef = useRef(false)
  // The version the draft was opened on: a live refresh must not let the draft overwrite a newer title.
  const draftVersionRef = useRef<number | null>(null)
  const pendingTitle =
    pendingEdit?.uid === item.uid && pendingEdit.version === item.version ? pendingEdit.title : null
  const displayTitle = pendingTitle ?? item.title

  // Wait for the live view to show the committed title/version before another edit binds to them.
  const canStartTitleEdit = canEditTitle && !offline && !titleSaving && pendingTitle === null

  const beginTitleEdit = (): void => {
    if (!canStartTitleEdit) {
      return
    }
    titleCancelledRef.current = false
    draftVersionRef.current = item.version
    setTitleDraft(item.title)
    setEditingTitle(true)
  }

  const cancelTitleEdit = (): void => {
    if (titleSaving) {
      return
    }
    titleCancelledRef.current = true
    draftVersionRef.current = null
    setEditingTitle(false)
    setTitleDraft(item.title)
  }

  const commitTitleEdit = async (): Promise<void> => {
    // A click-away blur during an in-flight Enter save must not send a second rename.
    if (offline || titleSaveInFlightRef.current || titleCancelledRef.current) {
      return
    }
    const next = titleDraft.trim()
    if (!next || next === item.title) {
      setEditingTitle(false)
      draftVersionRef.current = null
      setTitleDraft(item.title)
      return
    }
    titleSaveInFlightRef.current = true
    setTitleSaving(true)
    const draftVersion = draftVersionRef.current ?? item.version
    setPendingEdit(
      item.version === draftVersion ? { uid: item.uid, title: next, version: draftVersion } : null
    )
    try {
      await renameBotItem(bot, { uid: item.uid, version: draftVersion }, next)
      setEditingTitle(false)
      draftVersionRef.current = null
    } catch (error) {
      setPendingEdit(null)
      titleSaveInFlightRef.current = false
      setTitleSaving(false)
      toast.error(botErrorMessage(error))
      return
    }
    titleSaveInFlightRef.current = false
    setTitleSaving(false)
  }

  return (
    <div
      ref={headerRef}
      className={cn(
        'sticky top-0 z-10 flex shrink-0 flex-col gap-3 border-b border-border/60 bg-[var(--bot-item-surface,var(--sidebar))] pt-1 pb-2',
        BOT_ITEM_GUTTER
      )}
    >
      <fieldset disabled={offline} className="contents">
        <div>
          <div className="flex min-w-0 items-start gap-1">
            {editingTitle ? (
              <Input
                autoFocus
                aria-label={t('bots.items.edit.titleLabel', 'Item title')}
                readOnly={titleSaving}
                maxLength={BOT_ITEM_LIMITS.title}
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => void commitTitleEdit()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitTitleEdit()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    cancelTitleEdit()
                  }
                }}
                variant="name"
                className="h-7 min-w-0 flex-1"
              />
            ) : (
              <h2
                data-bot-item-title=""
                title={displayTitle}
                className="min-w-0 flex-1 text-[15px] font-semibold leading-[21px] text-foreground"
              >
                <button
                  type="button"
                  disabled={!canStartTitleEdit}
                  onClick={(event) => {
                    const selection = event.currentTarget.ownerDocument.getSelection()
                    if (
                      event.detail > 0 &&
                      selection &&
                      !selection.isCollapsed &&
                      selection.containsNode(event.currentTarget, true)
                    ) {
                      return
                    }
                    beginTitleEdit()
                  }}
                  className="line-clamp-2 select-text break-words text-left enabled:hover:underline disabled:cursor-default [@media(max-height:620px)]:line-clamp-1"
                >
                  <span className="font-normal tabular-nums text-muted-foreground">
                    {formatBotItemNumber(item.number)}
                  </span>{' '}
                  {displayTitle}
                </button>
              </h2>
            )}
            {canEditTitle && !editingTitle ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                className="mt-px shrink-0"
                disabled={!canStartTitleEdit}
                aria-label={t('bots.items.edit.rename', 'Rename item')}
                onClick={beginTitleEdit}
              >
                <Pencil className="size-3" />
              </Button>
            ) : null}
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
            <StatusMenu
              item={item}
              waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
              disabled={deleted || offline}
              onStatus={onStatus}
              snoozing={snoozing}
            />
            <NativeChatMessageTimestamp
              timestamp={item.createdAt}
              className="shrink-0 text-muted-foreground"
            />
          </div>
          {snoozed && item.snoozedUntil !== null ? (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <AlarmClock className="size-3 shrink-0" />
              <span className="min-w-0 truncate">
                {t('bots.items.snooze.until', 'Snoozed until {{when}}', {
                  when: formatBotItemSnoozeTime(item.snoozedUntil, now)
                })}
              </span>
              <Button
                variant="outline"
                size="xs"
                className="ml-auto h-[22px]"
                disabled={deleted || offline}
                onClick={() => {
                  if (!offline) {
                    snoozing.snooze([item], null)
                  }
                }}
              >
                {t('bots.items.snooze.unsnooze', 'Unsnooze')}
              </Button>
            </div>
          ) : null}
        </div>
        <BotItemLinkChips bot={bot} links={item.links} chat={chatTitle} />
      </fieldset>
    </div>
  )
}

function StatusMenu({
  item,
  waiting,
  disabled,
  onStatus,
  snoozing
}: {
  item: BotItem
  /** The item's host has Waiting. */
  waiting: boolean
  disabled: boolean
  onStatus: (to: BotItemStatus) => void
  snoozing: BotItemSnoozing
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  if (disabled && open) {
    setOpen(false)
  }
  return (
    <DropdownMenu open={!disabled && open} onOpenChange={(next) => setOpen(!disabled && next)}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="xs" className="-ml-1.5 shrink-0" disabled={disabled}>
          <BotItemStatusIcon status={item.status} />
          {botItemStatusName(item.status, t)}
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {botItemPickerStatuses(waiting).map((status) => (
          <DropdownMenuItem
            key={status}
            // Waiting again edits what it waits on.
            disabled={disabled || (status === item.status && status !== 'waiting')}
            onSelect={() => {
              if (!disabled) {
                onStatus(status)
              }
            }}
          >
            <span className="flex w-4 justify-center">
              <BotItemStatusIcon status={status} size="menu" />
            </span>
            <span className="flex-1">{botItemPickName(status, t)}</span>
            {status === item.status ? <Check className="size-3" /> : null}
          </DropdownMenuItem>
        ))}
        {isOpenBotItemStatus(item.status) ? (
          <>
            <DropdownMenuSeparator />
            <BotItemSnoozeMenuItems items={[item]} snoozing={snoozing} disabled={disabled} />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
