// Bot settings: the bot this one reports to on its computer, or its owner.
import { Network } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BOTS_REPORTS_TO_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { botManagers, planBotReportsTo } from '../../../../../shared/bots/bot-reporting-line'
import { BotAvatar } from '../BotAvatar'
import { updateBotReportsTo } from '../bot-update-reporting'
import { SettingsInsetRow } from './BotSettingsRows'

const OWNER_VALUE = '__owner__'
// A stored line that loops or names a missing bot reads as the owner but is not the owner's. No item
// has this value, so the control shows its placeholder and picking You is a change that clears the line.
const UNUSABLE_VALUE = ''

/** Offers only what a save keeps as chosen: top-level bots that don't report to this one. */
export function BotReportsToSelect({
  bot,
  bots,
  save
}: {
  bot: Bot
  /** Every bot on the same computer, this one included. */
  bots: readonly Bot[]
  /** null is the owner. Settles once the host has answered and `bots` shows its answer. */
  save: (reportsTo: string | null) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  // The pick shows on the control while its host files it. `bots` changes only to what the host saved,
  // so the org chart never draws the asked line before the reports that follow it have moved.
  const [picked, setPicked] = useState<{ botId: string; value: string } | null>(null)
  const managers = botManagers(bots)
  const manager = managers.get(bot.id)
  const kept = (other: Bot): boolean => {
    const plan = planBotReportsTo(bots, bot.id, other.id)
    return plan.ok && plan.reportsTo === other.id
  }
  // The saved manager is listed so the control can show it. When a save would refuse it or file the
  // bot elsewhere, as under a manager on a damaged or older line, it shows but cannot be picked.
  const choices = bots.filter((other) => other.id === manager?.id || kept(other))
  const hasReports = bots.some((other) => managers.get(other.id)?.id === bot.id)
  const stored = manager?.id ?? (bot.reportsTo === undefined ? OWNER_VALUE : UNUSABLE_VALUE)
  const title = t('bots.settingsView.reportsTo', 'Reports to')
  return (
    <SettingsInsetRow
      icon={<Network />}
      title={title}
      // The rule only: which bots moved is the host's to say, once it has saved.
      detail={
        stored === UNUSABLE_VALUE
          ? t(
              'bots.settingsView.reportsToUnusableDetail',
              'The saved line loops or names a bot that is gone. Pick You or a bot to replace it.'
            )
          : hasReports
            ? t(
                'bots.settingsView.reportsToReportsFollow',
                'Bots that report to it follow it to the bot you pick.'
              )
            : undefined
      }
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          value={(picked?.botId === bot.id ? picked.value : null) ?? stored}
          onValueChange={(next) => {
            const pick = { botId: bot.id, value: next }
            setPicked(pick)
            // A save that settles after a later pick leaves that pick on the control.
            void save(next === OWNER_VALUE ? null : next).finally(() =>
              setPicked((latest) => (latest === pick ? null : latest))
            )
          }}
        >
          <SelectTrigger size="xs" className="max-w-40" aria-label={title}>
            <SelectValue placeholder={t('bots.settingsView.reportsToUnusable', 'Unavailable')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OWNER_VALUE}>
              {t('bots.settingsView.reportsToOwner', 'You')}
            </SelectItem>
            {choices.map((choice) => (
              <SelectItem
                key={choice.id}
                value={choice.id}
                textValue={choice.name}
                disabled={!kept(choice)}
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <BotAvatar bot={choice} className="size-4 rounded-sm text-3xs" />
                  <span className="truncate">{choice.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}

/** Hidden where it could not be saved: an older host, a teammate's shared agent, or a computer with
 *  one bot. A lone bot still gets it when its stored line reads as no manager, so You can clear it. */
export function BotReportsToRow({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const supported = useBotHostHas(bot.hostId, BOTS_REPORTS_TO_RUNTIME_CAPABILITY)
  const bots = useHostBots(bot.hostId)
  const unusableLine = bot.reportsTo !== undefined && !botManagers(bots).has(bot.id)
  if (!supported || isSharedBotHost(bot.hostId) || (bots.length < 2 && !unusableLine)) {
    return null
  }
  // Names the reports the host says it moved, never ones worked out from the list shown here.
  const save = async (reportsTo: string | null): Promise<void> => {
    const moved = await updateBotReportsTo(bot, reportsTo)
    if (moved.length > 0) {
      const names = {
        names: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
          moved.map((report) => report.name)
        ),
        name: bot.name
      }
      toast.message(
        // Cleared to You, its reports stay where they are. The host names only bots further down a
        // damaged or older line, which it filed directly under this one.
        reportsTo === null
          ? t(
              'bots.settingsView.reportsToMovedUnder',
              '{{names}} moved directly under {{name}}.',
              names
            )
          : t('bots.settingsView.reportsToMoved', '{{names}} moved with {{name}}.', names)
      )
    }
  }
  return <BotReportsToSelect bot={bot} bots={bots} save={save} />
}
