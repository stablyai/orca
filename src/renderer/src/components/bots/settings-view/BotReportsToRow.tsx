// Bot settings: the bot this one reports to on its computer, or its owner.
import { Network } from 'lucide-react'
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
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { BotAvatar } from '../BotAvatar'
import { SettingsInsetRow } from './BotSettingsRows'

const OWNER_VALUE = '__owner__'

/** Offers only what a save keeps as chosen: top-level bots that don't report to this one. */
export function BotReportsToSelect({
  bot,
  bots,
  update
}: {
  bot: Bot
  /** Every bot on the same computer, this one included. */
  bots: readonly Bot[]
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const managers = botManagers(bots)
  const manager = managers.get(bot.id)
  const choices = bots.filter((other) => {
    const plan = planBotReportsTo(bots, bot.id, other.id)
    return other.id === manager?.id || (plan.ok && plan.reportsTo === other.id)
  })
  const reports = bots.filter((other) => managers.get(other.id)?.id === bot.id)
  const title = t('bots.settingsView.reportsTo', 'Reports to')
  return (
    <SettingsInsetRow
      icon={<Network />}
      title={title}
      detail={
        reports.length > 0
          ? t(
              'bots.settingsView.reportsToBringsReports',
              '{{names}} report to it and follow it to the bot you pick.',
              {
                count: reports.length,
                names: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
                  reports.map((report) => report.name)
                ),
                defaultValue_one: '{{names}} reports to it and follows it to the bot you pick.'
              }
            )
          : undefined
      }
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          value={manager?.id ?? OWNER_VALUE}
          onValueChange={(next) => void update({ reportsTo: next === OWNER_VALUE ? null : next })}
        >
          <SelectTrigger size="xs" className="max-w-40" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OWNER_VALUE}>
              {t('bots.settingsView.reportsToOwner', 'You')}
            </SelectItem>
            {choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id} textValue={choice.name}>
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

/** Hidden where it could not be saved: an older host, a teammate's shared agent, or a computer with one bot. */
export function BotReportsToRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const supported = useBotHostHas(bot.hostId, BOTS_REPORTS_TO_RUNTIME_CAPABILITY)
  const bots = useHostBots(bot.hostId)
  if (!supported || isSharedBotHost(bot.hostId) || bots.length < 2) {
    return null
  }
  return <BotReportsToSelect bot={bot} bots={bots} update={update} />
}
