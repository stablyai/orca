// Settings › Bots below the switches: each Orca account's Slack, Linear and GitHub once, then each
// computer's own group (its Enable switch, connectors, Google and Composio key).
import React, { useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, Laptop, Server, UserRound } from 'lucide-react'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { DiscordAccountSettings } from '@/components/bots/discord/DiscordAccountSettings'
import { GitHubAccountSettings } from '@/components/bots/github/GitHubAccountSettings'
import { GoogleAccountSettings } from '@/components/bots/google/GoogleAccountSettings'
import { LinearAccountSettings } from '@/components/bots/linear/LinearAccountSettings'
import { SlackWorkspacesSettings } from '@/components/bots/slack/SlackWorkspacesSettings'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { useBotHostNeedsBot } from '@/lib/bot-host-page'
import { botHostNeedsBotMessage } from '@/components/bots/bot-host-copy'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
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
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { BotSettingsAccount, BotSettingsComputer } from './bot-settings-computers'
import { useServerBotsEnabled } from './use-server-bots-enabled'
import { useBotSettingsServerDetail } from './bot-settings-server-detail'
import { PairedServerAgentAccessSection } from './PairedServerAgentAccessSwitch'
import { PairedHostServerAccessSwitches } from './PairedHostServerAccessSwitches'
import { usePairedServerAgentAccess } from './use-paired-server-agent-access'
import { ComposioKeySection, ComputerBots, ComputerConnectors } from './BotSettingsComputerSections'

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
  const [open, setOpen] = useState(true)
  const header = (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <h3 className="shrink-0 text-sm font-semibold">{title}</h3>
      {detail ? (
        <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
          · {detail}
        </span>
      ) : null}
    </span>
  )
  return (
    <section className="border-t border-border pt-6 first:border-t-0 first:pt-0">
      {children ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger variant="row">
            {header}
            {open ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="mt-4 space-y-6">{children}</div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <div className="flex items-center py-2">{header}</div>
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
              'Lets {{host}}’s bots take messages and run automations, for every device paired to it. Turning this off hides them everywhere; their folders, memory and chats stay on {{host}}.',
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
  const t = useTranslate()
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
      <ComposioKeySection
        computer={computer}
        description={t(
          'settings.bots.composioKeyOnHost',
          'One key for every bot on {{host}}, for the apps you connect at Composio. Your app sign-ins are held by Composio.',
          { host }
        )}
      />
    </SettingsGroup>
  )
}

/** The servers this computer is paired to and the hosts of agents shared with it, each with its
 *  switch for messages to bots here. */
function LocalPairedServers(): React.JSX.Element | null {
  const environments = useAppStore((state) => state.runtimeEnvironments)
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
  const t = useTranslate()
  const email = useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.email ?? null)
  return (
    <SettingsGroup icon={Laptop} title={computer.name} detail={email}>
      <ComputerBots computer={computer} />
      <LocalPairedServers />
      <ComputerConnectors computer={computer} />
      <GoogleAccountSettings target={botHostTarget(computer.hostId)} />
      <ComposioKeySection
        computer={computer}
        description={t(
          'settings.bots.composioKeyDescription',
          'One key for every bot on this computer, for the apps you connect at Composio. Your app sign-ins are held by Composio.'
        )}
      />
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
