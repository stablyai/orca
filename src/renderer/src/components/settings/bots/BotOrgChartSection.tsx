// Settings › Bots: who reports to whom on each computer, read-only. Each bot's own settings change it.
import { Network } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import type { Bot } from '../../../../../shared/bot-types'
import {
  type BotReportingNode,
  buildBotReportingTree
} from '../../../../../shared/bots/bot-reporting-line'
import type { BotSettingsComputer } from './bot-settings-computers'
import { SettingsGroup } from './BotSettingsGroups'

export type BotOrgChartHost = { hostId: string; name: string; bots: readonly Bot[] }

function BotOrgChartRows({
  nodes
}: {
  nodes: readonly BotReportingNode<Bot>[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {nodes.map(({ bot, reports }) => (
        // One group row per bot holds its own row and its reports, so the group rules off each bot
        // with what is under it. The row opens nothing: a bot's settings page is found by its id
        // alone, and two computers can each have a bot with the same id.
        <div key={bot.id} data-inset-row="" data-row-icon="">
          <SettingsInsetRow
            icon={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
            title={bot.name}
            detail={[
              botAgentLabel(bot.agent),
              bot.paused
                ? t('bots.settingsPage.paused', 'Paused')
                : t('bots.settingsPage.active', 'Active')
            ].join(' · ')}
            value={
              reports.length > 0
                ? t('settings.bots.orgChart.reports', '{{count}} reports', {
                    count: reports.length,
                    defaultValue_one: '{{count}} report'
                  })
                : null
            }
          />
          {reports.length > 0 ? (
            <SettingsGroupNestedRows>
              <BotOrgChartRows nodes={reports} />
            </SettingsGroupNestedRows>
          ) : null}
        </div>
      ))}
    </>
  )
}

/** One tree per computer that has a reporting line; nothing when no bot reports to another. */
export function BotOrgChart({
  hosts
}: {
  hosts: readonly BotOrgChartHost[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const trees = hosts
    .map((host) => ({ host, roots: buildBotReportingTree(host.bots) }))
    .filter(({ roots }) => roots.some((root) => root.reports.length > 0))
  if (trees.length === 0) {
    return null
  }
  return (
    <SettingsGroup
      icon={Network}
      title={t('settings.bots.orgChart.title', 'Org chart')}
      detail={t('settings.bots.orgChart.detail', 'who each bot reports to')}
    >
      {trees.map(({ host, roots }, index) => (
        <SettingsInsetGroup
          key={host.hostId}
          title={hosts.length > 1 ? host.name : undefined}
          foot={
            index === trees.length - 1
              ? t(
                  'settings.bots.orgChart.foot',
                  'Bots at the top level report to you. Change a line in a bot’s settings, under Reports to.'
                )
              : undefined
          }
        >
          <BotOrgChartRows nodes={roots} />
        </SettingsInsetGroup>
      ))}
    </SettingsGroup>
  )
}

export function BotOrgChartSection({
  computers
}: {
  computers: readonly BotSettingsComputer[]
}): React.JSX.Element | null {
  const bots = useBots()
  return (
    <BotOrgChart
      hosts={computers.map((computer) => ({
        hostId: computer.hostId,
        name: computer.name,
        bots: bots.filter((bot) => bot.hostId === computer.hostId)
      }))}
    />
  )
}
