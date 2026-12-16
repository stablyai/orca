// Snoozing items from a menu: a Snooze submenu with Later today, Tomorrow, Monday and Pick a time…,
// Unsnooze while snoozed, and the Snooze until dialog. The item keeps its status; the bot isn't mailed.
import { useMemo, useState } from 'react'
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
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isBotItemSnoozed, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemSnoozePresetName,
  botItemSnoozePresets
} from '../../../../../shared/bots/bot-item-snooze'
import { botErrorMessage } from '../bot-presentation'
import { BotItemOwnerChanged, botItemsByBot, snoozeBotItems } from './bot-item-bulk-writes'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { BotItemSnoozeDialog } from './BotItemSnoozeDialog'

export type BotItemSnoozing = {
  snooze: (items: readonly BotItem[], until: number | null) => void
  /** Opens the Snooze until dialog for these items. */
  pick: (items: readonly BotItem[]) => void
  /** The Snooze until dialog, mounted once beside the menus that open it. */
  dialog: React.ReactNode
}

/** Snooze writes for one bot's items; `done` runs once the host took one (a list clears its checks). */
/** `bot`: the items' bot, or each item's own in a group's merged list. */
export function useBotItemSnoozing(
  bot: BotRef | ((item: BotItem) => BotRef | null),
  done?: () => void
): BotItemSnoozing {
  const t = useTranslate()
  const [picking, setPicking] = useState<{
    items: readonly BotItem[]
    owners: ReadonlyMap<string, string>
  } | null>(null)
  const run = useLatestHandler(
    async (
      items: readonly BotItem[],
      until?: number | null,
      expected?: ReadonlyMap<string, string>
    ) => {
      try {
        const groups = botItemsByBot(items, bot, expected)
        if (until === undefined) {
          const owners = new Map<string, string>()
          for (const [ref, mine] of groups) {
            for (const item of mine) {
              owners.set(item.uid, botRefKey(ref))
            }
          }
          setPicking({ items, owners })
          return
        }
        await Promise.all(groups.map(([ref, mine]) => snoozeBotItems(ref, mine, until)))
        done?.()
      } catch (error) {
        toast.error(
          error instanceof BotItemOwnerChanged
            ? t(
                'bots.items.snooze.ownerChanged',
                'An item moved or is no longer available. Select the items again.'
              )
            : botErrorMessage(error)
        )
      }
    }
  )
  return useMemo<BotItemSnoozing>(
    () => ({
      snooze: (items, until) => void run(items, until),
      pick: (items) => void run(items),
      dialog: (
        <BotItemSnoozeDialog
          open={picking !== null}
          onSnooze={(until) => {
            if (picking) {
              void run(picking.items, until, picking.owners)
            }
            setPicking(null)
          }}
          onClose={() => setPicking(null)}
        />
      )
    }),
    [run, picking]
  )
}

export function BotItemSnoozeMenuItems({
  items,
  snoozing,
  inSubmenu = true
}: {
  items: readonly BotItem[]
  snoozing: BotItemSnoozing
  inSubmenu?: boolean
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
        <DropdownMenuItem key={preset.id} onSelect={() => snoozing.snooze(items, preset.at)}>
          {botItemSnoozePresetName(preset, t)}
          <DropdownMenuShortcut>{formatBotItemSnoozeTime(preset.at, now)}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => snoozing.pick(items)}>
        <CalendarDays />
        {t('bots.items.snooze.pick', 'Pick a time…')}
      </DropdownMenuItem>
    </>
  )
  return (
    <>
      {inSubmenu ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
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
        <DropdownMenuItem onSelect={() => snoozing.snooze(items, null)}>
          <AlarmClockOff />
          {t('bots.items.snooze.unsnooze', 'Unsnooze')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
