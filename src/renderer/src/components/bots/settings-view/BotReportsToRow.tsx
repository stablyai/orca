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
import { botManagers } from '../../../../../shared/bots/bot-reporting-line'
import { BotAvatar } from '../BotAvatar'
import { updateBotReportsTo } from '../bot-update-reporting'
import {
  REPORTS_TO_OWNER,
  REPORTS_TO_UNUSABLE,
  reportsToChoices,
  reportsToPicked
} from './bot-reports-to-choices'
import { SettingsInsetRow } from './BotSettingsRows'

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
  const { stored, choices } = reportsToChoices(bots, bot)
  const hasReports = bots.some((other) => managers.get(other.id)?.id === bot.id)
  const title = t('bots.settingsView.reportsTo', 'Reports to')
  return (
    <SettingsInsetRow
      icon={<Network />}
      title={title}
      // The rule only: which bots moved is the host's to say, once it has saved.
      detail={
        stored === REPORTS_TO_UNUSABLE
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
            void save(reportsToPicked(next)).finally(() =>
              setPicked((latest) => (latest === pick ? null : latest))
            )
          }}
        >
          <SelectTrigger size="xs" className="max-w-40" aria-label={title}>
            <SelectValue placeholder={t('bots.settingsView.reportsToUnusable', 'Unavailable')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={REPORTS_TO_OWNER}>
              {t('bots.settingsView.reportsToOwner', 'You')}
            </SelectItem>
            {choices.map(({ bot: choice, value, pickable }) => (
              <SelectItem key={value} value={value} textValue={choice.name} disabled={!pickable}>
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
