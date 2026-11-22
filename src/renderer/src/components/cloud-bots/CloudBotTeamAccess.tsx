// A team bot's effective setup, as the server resolved it: where the bot and its workers run, where
// people can reach it, what it works with, and who can ask, administer, inspect, operate, approve and
// merge. Read-only: edits go through setup, and the server re-checks every action.
import React from 'react'
import {
  Bot,
  CalendarClock,
  Cloud,
  Cpu,
  GitBranch,
  Globe,
  KeyRound,
  Layers,
  MessageSquare,
  Server,
  Sparkles
} from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { ORCA_CLOUD_LABEL } from '@/components/new-workspace/run-target/run-target-options'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { SlackIcon } from '@/components/icons/SlackIcon'
import type { GetBotResponse, RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { CloudBotWhoCanGroup } from './CloudBotWhoCanGroup'

type Bot = GetBotResponse

function placeLabel(place: string, t: Translate): string {
  return place === 'orca_cloud' ? ORCA_CLOUD_LABEL : t('cloudBots.access.placeUnknown', 'Elsewhere')
}

export function CloudBotPlacementGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { botRunsOn, workersRunOn } = bot.effective
  return (
    <SettingsInsetGroup title={t('cloudBots.access.placement', 'Where it runs')}>
      <SettingsInsetRow
        icon={<Cloud />}
        title={t('cloudBots.access.botRunsOn', 'Bot runs on')}
        value={placeLabel(botRunsOn, t)}
        detail={t(
          'cloudBots.access.botRunsOnDetail',
          'It reads requests and plans the work there, while your computer is off.'
        )}
        wrapDetail
      />
      <SettingsInsetRow
        icon={<Server />}
        title={t('cloudBots.access.workersRunOn', 'Workers run on')}
        value={placeLabel(workersRunOn, t)}
        detail={t(
          'cloudBots.access.workersRunOnDetail',
          'Each task gets its own machine and branch, up to {{count}} at once.',
          { count: bot.policy.budgets.maxConcurrentWorkers }
        )}
        wrapDetail
      />
    </SettingsInsetGroup>
  )
}

function SourceIcon({ source }: { source: string }): React.JSX.Element {
  switch (source) {
    case 'slack':
      return <SlackIcon />
    case 'linear':
      return <LinearIcon />
    case 'github':
      return <GitHubIcon />
    case 'schedule':
      return <CalendarClock />
    default:
      return <MessageSquare />
  }
}

function sourceName(source: string, t: Translate): string {
  switch (source) {
    case 'slack':
      return 'Slack'
    case 'linear':
      return 'Linear'
    case 'github':
      return 'GitHub'
    case 'schedule':
      return t('cloudBots.source.scheduleTitle', 'Schedule')
    default:
      return 'Orca'
  }
}

function routeDetail(route: RouteView, t: Translate): string {
  const mode =
    route.conversationMode === 'thread'
      ? t('cloudBots.access.mode.thread', 'Replies in the thread')
      : route.conversationMode === 'single'
        ? t('cloudBots.access.mode.single', 'One ongoing conversation')
        : t('cloudBots.access.mode.new', 'A new conversation each time')
  const reacts = Object.entries(route.eventPolicy)
    .filter(([, disposition]) => disposition === 'react')
    .map(([event]) => event.replaceAll('_', ' '))
  return reacts.length
    ? t('cloudBots.access.routeReacts', '{{mode}} · starts work on {{events}}', {
        mode,
        events: reacts.join(', ')
      })
    : mode
}

/** Where people can reach the bot: Orca always, then each route; the reach labels are the server's. */
export function CloudBotReachGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const enabled = bot.routes.filter((route) => route.state === 'enabled')
  const off = bot.routes.filter((route) => route.state !== 'enabled')
  const used = new Map<string, number>()
  return (
    <SettingsInsetGroup
      title={t('cloudBots.access.reach', 'Where people can ask')}
      foot={
        bot.routes.length === 0
          ? t('cloudBots.access.reachEmpty', 'Connect Slack or Linear in setup to ask from there.')
          : undefined
      }
    >
      <SettingsInsetRow
        icon={<Bot />}
        title={sourceName('orca', t)}
        detail={t('cloudBots.access.reachOrca', 'Ask from this bot’s page in Orca')}
      />
      {bot.effective.reach.map((entry) => {
        // Pair each reach label with the next enabled route of its source, for its detail line.
        const nth = used.get(entry.source) ?? 0
        used.set(entry.source, nth + 1)
        const route = enabled.filter((candidate) => candidate.source === entry.source)[nth]
        return (
          <SettingsInsetRow
            key={`${entry.source}:${entry.label}:${nth}`}
            icon={<SourceIcon source={entry.source} />}
            title={`${sourceName(entry.source, t)} · ${entry.label}`}
            detail={route ? routeDetail(route, t) : undefined}
          />
        )
      })}
      {off.map((route) => (
        <SettingsInsetRow
          key={route.routeId}
          icon={<SourceIcon source={route.source} />}
          title={sourceName(route.source, t)}
          value={t('cloudBots.access.routeOff', 'Off')}
          muted
        />
      ))}
    </SettingsInsetGroup>
  )
}

export function CloudBotResourcesGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { policy } = bot
  const hosts = policy.egress.extraHosts
  return (
    <SettingsInsetGroup title={t('cloudBots.access.resources', 'What it works with')}>
      <SettingsInsetRow
        icon={<GitBranch />}
        title={policy.repo.fullName}
        detail={t('cloudBots.access.repoDetail', 'Branches from and opens PRs into {{branch}}', {
          branch: policy.repo.baseBranch
        })}
      />
      <SettingsInsetRow
        icon={<Cpu />}
        title={t('cloudBots.access.environment', 'Environment')}
        value={
          policy.environment.machineSize === 'large'
            ? t('cloudBots.access.machineLarge', 'Large machine')
            : t('cloudBots.access.machineStandard', 'Standard machine')
        }
        detail={
          policy.environment.buildId
            ? t('cloudBots.access.buildPinned', 'Pinned to one environment build')
            : t('cloudBots.access.buildLatest', 'Uses the environment’s latest build')
        }
      />
      <SettingsInsetRow
        icon={<Sparkles />}
        title={t('cloudBots.access.model', 'Model')}
        value={[policy.harness.model, policy.harness.effort].filter(Boolean).join(' · ')}
      />
      {/* An agent login has its own group, with its actions. */}
      {policy.payer.kind === 'bot_secret' ? (
        <SettingsInsetRow
          icon={<KeyRound />}
          title={t('cloudBots.access.payerTeamKey', 'The team’s API key')}
          detail={t(
            'cloudBots.access.payerTeamKeyDetail',
            'Stored as {{name}}; the bot never sees it.',
            { name: policy.payer.secretName ?? '' }
          )}
          wrapDetail
        />
      ) : null}
      <SettingsInsetRow
        icon={<Globe />}
        title={t('cloudBots.access.network', 'Network')}
        detail={
          hosts.length
            ? t('cloudBots.access.networkExtra', 'Orca’s default list, plus {{hosts}}', {
                hosts: hosts.join(', ')
              })
            : t('cloudBots.access.networkDefault', 'Orca’s default list of package and Git hosts')
        }
        wrapDetail
      />
      <SettingsInsetRow
        icon={<Layers />}
        title={t('cloudBots.access.limits', 'Limits')}
        detail={t(
          'cloudBots.access.limitsDetail',
          'Up to {{tasks}} tasks a run, {{workers}} at once, {{minutes}} min of machine time',
          {
            tasks: policy.budgets.maxTasksPerRun,
            workers: policy.budgets.maxConcurrentWorkers,
            minutes: policy.budgets.runMaxComputeMin
          }
        )}
        wrapDetail
      />
    </SettingsInsetGroup>
  )
}

/** Effective placement, reach, resources and access, in that order. */
export function CloudBotTeamAccess({ bot }: { bot: Bot }): React.JSX.Element {
  return (
    <div className="space-y-5">
      <CloudBotPlacementGroup bot={bot} />
      <CloudBotReachGroup bot={bot} />
      <CloudBotResourcesGroup bot={bot} />
      <CloudBotWhoCanGroup bot={bot} />
    </div>
  )
}
