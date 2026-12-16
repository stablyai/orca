// Settings › Bots below the switches: each Orca account's Slack, Linear and GitHub once, then each
// computer's own group (its Enable switch, connectors, Google and Composio key).
import React, { useSyncExternalStore } from 'react'
import { ChevronRight, Laptop, Server, UserRound } from 'lucide-react'
import {
  ACCOUNT_CONNECTORS,
  type BotConnector,
  botsLinkSummary,
  useBotConnectorAvailable
} from '@/components/bots/bot-connectors'
import { BotHostSignInNotice } from '@/components/bots/BotConnectorsHostNotice'
import { ComposioKeyControl } from '@/components/bots/composio/ComposioKeyControl'
import { useComposioEventsHolder } from '@/components/bots/composio/composio-key-client'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { DiscordAccountSettings } from '@/components/bots/discord/DiscordAccountSettings'
import { GitHubAccountSettings } from '@/components/bots/github/GitHubAccountSettings'
import { GoogleAccountSettings } from '@/components/bots/google/GoogleAccountSettings'
import { useGoogleHost } from '@/components/bots/google/google-connect-client'
import { LinearAccountSettings } from '@/components/bots/linear/LinearAccountSettings'
import {
  slackWorkspaces,
  SlackWorkspacesSettings
} from '@/components/bots/slack/SlackWorkspacesSettings'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { useBotHostNeedsBot } from '@/lib/bot-host-page'
import { botHostNeedsBotMessage } from '@/components/bots/bot-host-copy'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { wakeRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake'
import { SettingsSubsectionHeader, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { BotSettingsAccount, BotSettingsComputer } from './bot-settings-computers'
import { useServerBotsEnabled } from './use-server-bots-enabled'
import { useBotSettingsServerDetail } from './bot-settings-server-detail'
import { PairedServerAgentAccessSection } from './PairedServerAgentAccessSwitch'
import { PairedHostServerAccessSwitches } from './PairedHostServerAccessSwitches'
import { usePairedServerAgentAccess } from './use-paired-server-agent-access'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { openBotSettingsPage } from '@/components/bots/bot-settings-open'
import {
  SETTINGS_INSET_ROW_RULES,
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'

/** One group: an icon, its name, then what it is or why it is closed; open unless it has no body. */
function SettingsGroup({
  icon: Icon,
  title,
  detail,
  children
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  detail: string | null
  children?: React.ReactNode
}): React.JSX.Element {
  const header = (
    <span className="flex min-w-0 flex-1 items-start gap-2 text-left">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 whitespace-normal wrap-anywhere">
        <span className="text-sm font-semibold">{title}</span>
        {detail ? (
          <span className="text-xs font-normal text-muted-foreground">{detail}</span>
        ) : null}
      </span>
    </span>
  )
  return (
    <section className="border-t border-border pt-6 first:border-t-0 first:pt-0">
      {children ? (
        <Collapsible defaultOpen>
          <h3>
            <CollapsibleTrigger variant="row">
              {header}
              <ChevronRight className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]:rotate-90" />
            </CollapsibleTrigger>
          </h3>
          <CollapsibleContent>
            <div className="mt-4 space-y-6">{children}</div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <h3 className="flex items-center py-2">{header}</h3>
      )}
    </section>
  )
}

/** An Orca account's Slack workspaces, Linear and GitHub, answered by one computer on it. */
export function BotAccountGroup({ account }: { account: BotSettingsAccount }): React.JSX.Element {
  const t = useTranslate()
  const computers = account.computers.join(', ')
  return (
    <SettingsGroup
      icon={UserRound}
      title={account.email ?? t('settings.bots.group.noAccount', 'Orca account')}
      detail={
        !account.email
          ? t('settings.bots.group.notSignedIn', 'Not signed in · {{computers}}', { computers })
          : account.own
            ? t('settings.bots.group.yourAccount', 'your account · {{computers}}', { computers })
            : computers
      }
    >
      <SlackWorkspacesSettings
        hostId={account.hostId}
        botHostIds={account.hostIds}
        account={account.email}
      />
      <LinearAccountSettings hostId={account.hostId} hostName={account.hostName} />
      <DiscordAccountSettings
        hostId={account.hostId}
        botHostIds={account.hostIds}
        hostName={account.hostName}
      />
      <GitHubAccountSettings hostId={account.hostId} hostName={account.hostName} />
    </SettingsGroup>
  )
}

function connectorSummary(
  id: BotConnector['id'],
  bots: readonly Bot[],
  googleConnected: boolean
): string {
  if (id === 'discord' || id === 'telegram' || id === 'lark') {
    return botsLinkSummary(bots, id)
  }
  const connected =
    id === 'linear'
      ? bots.some((bot) => bot.linear)
      : id === 'github'
        ? bots.some((bot) => bot.github)
        : id === 'google'
          ? googleConnected
          : slackWorkspaces(bots).length > 0
  if (connected) {
    return translate('settings.bots.slackConnected', 'Connected')
  }
  const empty: Partial<Record<BotConnector['id'], string>> = {
    linear: translate('settings.bots.noLinearBots', 'No bots on Linear yet'),
    github: translate('settings.bots.noGitHubBots', 'No bots on GitHub yet'),
    google: translate('settings.bots.googleNotConnected', 'Not connected yet')
  }
  return empty[id] ?? translate('settings.bots.noSlackWorkspaces', 'No Slack workspaces yet')
}

/** Where people can reach one computer's bots, and why not when its server isn't signed in. */
function ComputerConnectors({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const t = useTranslate()
  const bots = useHostBots(computer.hostId)
  const available = useBotConnectorAvailable(computer.hostId)
  const google = useGoogleHost(botHostTarget(computer.hostId))
  const googleConnected = google.status === 'ready' && google.google.accounts.length > 0
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('settings.bots.connectors', 'Connectors')}
        description={
          computer.local
            ? t('settings.bots.connectorsDescription', 'Where people can reach your bots.')
            : t('settings.bots.connectorsOnHost', 'Where people can reach the bots on {{host}}.', {
                host: computer.name
              })
        }
      />
      {computer.local ? null : (
        <BotHostSignInNotice hostId={computer.hostId} host={computer.name} />
      )}
      <ul className="divide-y divide-border rounded-md border border-border">
        {ACCOUNT_CONNECTORS.filter(
          (c) => (c.id !== 'telegram' && c.id !== 'lark') || available(c)
        ).map((connector) => (
          <li
            key={connector.id}
            aria-disabled={!available(connector)}
            className="flex items-center gap-3 px-3 py-2.5 text-sm aria-disabled:text-muted-foreground"
          >
            <connector.Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{connector.label}</span>
            <span className="text-xs text-muted-foreground">
              {available(connector)
                ? connectorSummary(connector.id, bots, googleConnected)
                : t('settings.bots.comingSoon', 'Coming soon')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The computer's bots, each opening its settings in place of this list. */
function ComputerBots({ computer }: { computer: BotSettingsComputer }): React.JSX.Element | null {
  const t = useTranslate()
  const bots = useHostBots(computer.hostId)
  if (bots.length === 0) {
    return null
  }
  const title = t('settings.bots.title', 'Bots')
  return (
    <SettingsInsetGroup title={title}>
      <SettingsGroupScrollRows
        rowCount={bots.length}
        label={title}
        inset
        rowsClassName={SETTINGS_INSET_ROW_RULES}
      >
        {bots.map((bot) => (
          <SettingsInsetRow
            key={bot.id}
            icon={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
            title={bot.name}
            detail={[
              botAgentLabel(bot.agent),
              bot.paused
                ? t('bots.settingsPage.paused', 'Paused')
                : t('bots.settingsPage.active', 'Active')
            ].join(' · ')}
            onOpen={() => openBotSettingsPage(bot.id)}
          />
        ))}
      </SettingsGroupScrollRows>
    </SettingsInsetGroup>
  )
}

function ServerEnableRow({
  hostId,
  host
}: {
  hostId: ExecutionHostId
  host: string
}): React.JSX.Element {
  const t = useTranslate()
  const { enabled, blocked, set } = useServerBotsEnabled(hostId, host)
  return (
    <SettingsSwitchRow
      label={t('settings.bots.enableOnHost', 'Enable bots on {{host}}', { host })}
      description={
        blocked
          ? t('settings.bots.teamDisabled', 'Bots are turned off by your team.')
          : t(
              'settings.bots.enableOnHostDescription',
              'Allow bot messages and automations on {{host}} across paired devices. Turning this off hides bots everywhere but keeps files, memory and chats on {{host}}.',
              { host }
            )
      }
      checked={enabled ?? false}
      disabled={enabled === null || blocked}
      onChange={() => void set(!enabled)}
    />
  )
}

/** The account a live server runs as, or why it has none. */
function useServerAccountLine(computer: BotSettingsComputer): string | null {
  const t = useTranslate()
  const account = useBotHostOrcaAccount(computer.hostId)
  if (!account || account.state === 'unconfigured') {
    return null
  }
  if (account.state === 'signed-in') {
    return account.email ?? null
  }
  return account.state === 'signed-out'
    ? t('settings.bots.group.signedOut', 'Signed out of Orca')
    : t('settings.bots.group.signInChanged', 'Orca sign-in changed')
}

function ServerGroup({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const t = useTranslate()
  const relayed = useSyncExternalStore(
    subscribeRelayedWslHosts,
    () => relayedWslHostOf(computer.hostId),
    () => relayedWslHostOf(computer.hostId)
  )
  const { detail, wake } = useBotSettingsServerDetail(computer, t, relayed)
  if (detail === null) {
    return <LiveServerGroup computer={computer} />
  }
  return (
    <SettingsGroup icon={Server} title={computer.name} detail={detail}>
      {wake ? (
        <div>
          <Button variant="outline" size="sm" onClick={() => void wakeRelayedWslHost(wake)}>
            {t('hosts.relayedWsl.wake', 'Wake')}
          </Button>
        </div>
      ) : null}
    </SettingsGroup>
  )
}

function LiveServerGroup({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const host = computer.name
  const needsBot = useBotHostNeedsBot(computer.hostId)
  return (
    <SettingsGroup icon={Server} title={host} detail={useServerAccountLine(computer)}>
      {needsBot ? (
        <p role="status" className="text-settings-detail text-muted-foreground">
          {botHostNeedsBotMessage(host)}
        </p>
      ) : null}
      <ServerEnableRow hostId={computer.hostId} host={host} />
      <ComputerBots computer={computer} />
      <PairedHostServerAccessSwitches hostId={computer.hostId} />
      <ComputerConnectors computer={computer} />
      <GoogleAccountSettings target={botHostTarget(computer.hostId)} />
      <ComposioKeySection computer={computer} />
    </SettingsGroup>
  )
}

function ComposioKeySection({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const t = useTranslate()
  const description = computer.local
    ? t(
        'settings.bots.composioKeyDescription',
        'All bots on this computer share this key. Composio stores your app sign-ins.'
      )
    : t(
        'settings.bots.composioKeyOnHost',
        'All bots on {{host}} share this key. Composio stores your app sign-ins.',
        { host: computer.name }
      )
  const holder = useComposioEventsHolder(computer.hostId)
  const holderName = useAppStore((state) =>
    holder ? selectExecutionHostDisplayLabel(state, holder) : null
  )
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('settings.bots.composioKey', 'Composio key')}
        description={description}
      />
      <ComposioKeyControl hostId={computer.hostId} />
      {holder === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'settings.bots.composioEventsElsewhere',
            'Composio events for this key go to {{holder}}. Use a separate key on {{host}}.',
            {
              holder:
                holderName ?? t('settings.bots.composioEventsAnotherComputer', 'another computer'),
              host: computer.name
            }
          )}
        </p>
      )}
    </section>
  )
}

/** The servers this computer is paired to and the hosts of agents shared with it, each with its
 *  switch for messages to bots here. */
function LocalPairedServers(): React.JSX.Element | null {
  const environments = useAppStoreKey('runtimeEnvironments')
  const sharedIds = useSharedBotHosts().map((host) => host.environmentId)
  const { servers, setAccess } = usePairedServerAgentAccess([
    ...environments.map((environment) => environment.id),
    ...sharedIds
  ])
  // A shared agent's host reads as the sidebar names it: a rename, else its owner's computer.
  const sharedLabels = useAppStore((state) =>
    sharedIds
      .map((id) => selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(id)))
      .join('\n')
  ).split('\n')
  const labelOf = new Map(sharedIds.map((id, index) => [id, sharedLabels[index]]))
  return (
    <PairedServerAgentAccessSection
      servers={[...servers.values()].map((server) =>
        server.sharedAgentName && labelOf.get(server.environmentId)
          ? { ...server, serverName: labelOf.get(server.environmentId)! }
          : server
      )}
      onChange={(server, allowed) => setAccess(server.environmentId, allowed)}
    />
  )
}

/** This computer's group: its connectors, Google and Composio key; its switch is at the top. */
function LocalGroup({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const email = useAppStoreKey('orcaProfileAuthStatus', (s) => s?.cloud?.email ?? null)
  return (
    <SettingsGroup icon={Laptop} title={computer.name} detail={email}>
      <ComputerBots computer={computer} />
      <LocalPairedServers />
      <ComputerConnectors computer={computer} />
      <GoogleAccountSettings target={botHostTarget(computer.hostId)} />
      <ComposioKeySection computer={computer} />
    </SettingsGroup>
  )
}

export function BotComputerGroup({
  computer
}: {
  computer: BotSettingsComputer
}): React.JSX.Element {
  return computer.local ? <LocalGroup computer={computer} /> : <ServerGroup computer={computer} />
}
