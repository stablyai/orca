// Settings › Bots: who reports to whom on each computer, read-only. Each bot's own settings change it.
import { Fragment } from 'react'
import { Network } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { openBotSettingsPage } from '@/components/bots/bot-settings-open'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import {
  type BotReportingNode,
  buildBotReportingTree
} from '../../../../../shared/bots/bot-reporting-line'
import type { BotSettingsComputer } from './bot-settings-computers'
import { SettingsGroup } from './BotSettingsGroups'

export type BotOrgChartHost = { hostId: string; name: string; bots: readonly Bot[] }

// One step per level. Writes keep lines one level deep, so only older records reach the later steps.
const INDENT = ['', 'pl-9', 'pl-15', 'pl-21']

function BotOrgChartRows({
  nodes,
  depth = 0
}: {
  nodes: readonly BotReportingNode<Bot>[]
  depth?: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {nodes.map(({ bot, reports }) => (
        // A fragment per bot keeps every row a direct child of the group, which draws the hairlines.
        <Fragment key={bot.id}>
          <SettingsInsetRow
            className={INDENT[Math.min(depth, INDENT.length - 1)]}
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
            onOpen={() => openBotSettingsPage(bot.id)}
          />
          <BotOrgChartRows nodes={reports} depth={depth + 1} />
        </Fragment>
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
