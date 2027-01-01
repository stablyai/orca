// Snoozing items from a menu: a Snooze submenu with In 1 hour, Later today, Tomorrow, Monday and
// Pick a time…, Unsnooze while snoozed, and the Snooze until dialog. The item keeps its status; the
// bot isn't mailed.
import { createContext, useContext, useMemo, useRef, useState } from 'react'
import { AlarmClock, AlarmClockOff, CalendarDays } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isBotItemSnoozed, type BotItem } from '#shared/bots/items/bot-items'
import {
  botItemSnoozePresetName,
  botItemSnoozePresets,
  botItemSnoozePresetUntil
} from '#shared/bots/items/bot-item-snooze'
import { botErrorMessage } from '../../core/bot-presentation'
import { botItemsByBot, snoozeBotItems } from '../list/use-bot-items'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { BotItemSnoozeDialog, initialSnoozePicker, type SnoozePicker } from './BotItemSnoozeDialog'

export type BotItemSnoozing = {
  snooze: (items: readonly BotItem[], until: number | null) => void
  /** Opens the Snooze until dialog for these items. */
  pick: (items: readonly BotItem[], returnFocus?: () => void) => void
  /** The Snooze until dialog, mounted once beside the menus that open it. */
  dialog: React.ReactNode
}

type SnoozeDraft = { items: readonly BotItem[] | null; picker: SnoozePicker }

function initialDraft(): SnoozeDraft {
  return { items: null, picker: initialSnoozePicker() }
}

const Draft = createContext<[SnoozeDraft, (draft: SnoozeDraft) => void] | null>(null)

export function BotItemSnoozeScope({ children }: { children: React.ReactNode }): React.JSX.Element {
  const draft = useState(initialDraft)
  return <Draft value={draft}>{children}</Draft>
}

/** Snooze writes for one bot's items; `done` runs once the host took one (a list clears its checks). */
/** `bot`: the items' bot, or each item's own in a group's merged list. */
export function useBotItemSnoozing(
  bot: BotRef | ((item: BotItem) => BotRef),
  done?: () => void
): BotItemSnoozing {
  const local = useState(initialDraft)
  const restoreFocus = useRef<(() => void) | undefined>(undefined)
  const [{ items, picker }, setDraft] = useContext(Draft) ?? local
  // Stable across renders, so the rows it's handed to stay memoized.
  const snooze = useLatestHandler((items: readonly BotItem[], until: number | null): void => {
    void Promise.all(
      botItemsByBot(items, bot).map(([ref, mine]) => snoozeBotItems(ref, mine, until))
    )
      .then(() => done?.())
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  })
  return useMemo(
    () => ({
      snooze,
      pick: (items: readonly BotItem[], returnFocus?: () => void) => {
        restoreFocus.current = returnFocus
        setDraft({ items, picker: initialSnoozePicker() })
      },
      dialog: (
        <BotItemSnoozeDialog
          open={items !== null}
          onCloseAutoFocus={(event) => {
            const restore = restoreFocus.current
            restoreFocus.current = undefined
            if (restore && document.activeElement === document.body) {
              event.preventDefault()
              restore()
            }
          }}
          picker={picker}
          onChange={(picker) => setDraft({ items, picker })}
          onSnooze={(until) => {
            if (items) {
              snooze(items, until)
            }
            setDraft({ items: null, picker })
          }}
          onClose={() => setDraft({ items: null, picker })}
        />
      )
    }),
    [snooze, items, picker, setDraft]
  )
}

export function BotItemSnoozeMenuItems({
  items,
  snoozing,
  captureFocus,
  inSubmenu = true,
  disabled = false
}: {
  items: readonly BotItem[]
  snoozing: BotItemSnoozing
  captureFocus?: () => () => void
  inSubmenu?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Read as the menu opens; the presets resolve against it.
  const [now] = useState(Date.now)
  const only = items.length === 1 ? items[0] : undefined
  const snoozedUntil = only && isBotItemSnoozed(only, now) ? only.snoozedUntil : null
  const anySnoozed = items.some((item) => isBotItemSnoozed(item, now))
  const options = (
    <>
      {botItemSnoozePresets(now).map((preset) => (
        <DropdownMenuItem
          key={preset.id}
          disabled={disabled}
          onSelect={() => {
            if (!disabled) {
              snoozing.snooze(items, botItemSnoozePresetUntil(preset))
            }
          }}
        >
          {botItemSnoozePresetName(preset, t)}
          <DropdownMenuShortcut>{formatBotItemSnoozeTime(preset.at, now)}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={disabled}
        onSelect={() => {
          if (!disabled) {
            snoozing.pick(items, captureFocus?.())
          }
        }}
      >
        <CalendarDays />
        {t('bots.items.snooze.pick', 'Pick a time…')}
      </DropdownMenuItem>
    </>
  )
  return (
    <>
      {inSubmenu ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={disabled}>
            <AlarmClock />
            {snoozedUntil !== null
              ? t('bots.items.snooze.until', 'Snoozed until {{when}}', {
                  when: formatBotItemSnoozeTime(snoozedUntil, now)
                })
              : t('bots.items.snooze.menu', 'Snooze')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>{options}</DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : (
        options
      )}
      {anySnoozed ? (
        <DropdownMenuItem
          disabled={disabled}
          onSelect={() => {
            if (!disabled) {
              snoozing.snooze(items, null)
            }
          }}
        >
          <AlarmClockOff />
          {t('bots.items.snooze.unsnooze', 'Unsnooze')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
