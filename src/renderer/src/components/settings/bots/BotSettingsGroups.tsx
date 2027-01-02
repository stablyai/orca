// Settings › Bots below the switches: each Orca account's Slack, Linear and GitHub once, then each
// computer's own group (its Enable switch, connectors, Google and Composio key).
import { SharedBotPrimary, primarySummary } from './SharedBotPrimary'
import React, { useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  isEphemeralVmRuntimeEnvironment,
  isListedRemoteServer
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { ChevronRight, Laptop, Server, UserRound } from 'lucide-react'
import {
  ACCOUNT_CONNECTORS,
  useBotConnectorAvailable
} from '@/components/bots/connectors/bot-connectors'
import { BotHostSignInNotice } from '@/components/bots/connectors/BotConnectorsHostNotice'
import { isOthersBot, othersBotText } from '@/lib/bots/others-bot'
import { ComposioKeyControl } from '@/components/bots/composio/ComposioKeyControl'
import { useComposioEventsHolder } from '@/components/bots/composio/composio-key-client'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { DiscordAccountSettings } from '@/components/bots/discord/DiscordAccountSettings'
import { useOrcaCloudSignedOut } from '@/components/bots/connectors/orca-cloud-signed-out'
import { useBotDiscordRead } from '@/lib/bots/connectors/bot-discord-state'
import { GitHubAccountSettings } from '@/components/bots/github/GitHubAccountSettings'
import { GoogleAccountSettings } from '@/components/bots/google/GoogleAccountSettings'
import { useGoogleHost } from '@/components/bots/google/google-connect-client'
import { LinearAccountSettings } from '@/components/bots/linear/LinearAccountSettings'
import { SlackWorkspacesSettings } from '@/components/bots/slack/SlackWorkspacesSettings'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { useBotHostNeedsBot } from '@/lib/bots/hosts/bot-host-page'
import { botHostNeedsBotMessage } from '@/lib/host-copy/bot-host-copy'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botHostTarget } from '@/lib/bot-hosts'
import { botSettingsKey } from '@/lib/bots/settings/bot-settings-place'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BOTS_WORK_CHOICES_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { wakeRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake'
import { SettingsSubsectionHeader, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { BotSettingsAccount, BotSettingsComputer } from './bot-settings-computers'
import { BotWorkChoiceDefaultRows } from './BotWorkChoiceRows'
import { useServerBotsEnabled } from './use-server-bots-enabled'
import { connectorSummary, discordConnectorSummary } from './bot-settings-connector-summary'
import { useBotSettingsServerDetail } from './bot-settings-server-detail'
import { ServerUpdateLink, PairedServerAgentAccessSection } from './PairedServerAgentAccessSwitch'
import { PairedHostServerAccessSwitches } from './PairedHostServerAccessSwitches'
import { usePairedServerAgentAccess } from './use-paired-server-agent-access'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { openBotSettingsPage } from '@/lib/bots/settings/bot-settings-open'
import { SettingsInsetRow } from '@/components/bots/settings-view/BotSettingsRows'
import {
  SETTINGS_GROUP_BLOCK_CLASS,
  SETTINGS_GROUP_LIST_CLASS,
  SettingsGroup,
  SettingsGroupInsetList
} from '../section-layout/SettingsGroup'

/** One host or account card: an icon and name over the card, what it is or why it is closed under it. */
function BotHostGroup({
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
  const heading = (
    <span className="block min-w-0 space-y-1 text-left whitespace-normal wrap-anywhere">
      <span className="flex items-center gap-2 text-settings-heading font-semibold">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        {title}
      </span>
      {detail ? (
        <span className="block text-settings-detail font-normal text-muted-foreground">
          {detail}
        </span>
      ) : null}
    </span>
  )
  if (!children) {
    return <h3>{heading}</h3>
  }
  return (
    <Collapsible defaultOpen>
      <h3>
        <CollapsibleTrigger variant="row">
          {heading}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]:rotate-90" />
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent className="mt-1">
        <SettingsGroup>{children}</SettingsGroup>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** An Orca account's Slack workspaces, Linear and GitHub, answered by one computer on it. */
export function BotAccountGroup({ account }: { account: BotSettingsAccount }): React.JSX.Element {
  const t = useTranslate()
  const computers = account.computers.join(', ')
  return (
    <BotHostGroup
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
      <SlackWorkspacesSettings hostIds={account.hostIds} account={account.email} />
      <LinearAccountSettings hostId={account.hostId} hostName={account.hostName} />
      <DiscordAccountSettings
        hostId={account.hostId}
        botHostIds={account.hostIds}
        hostName={account.hostName}
      />
      <GitHubAccountSettings hostId={account.hostId} hostName={account.hostName} />
    </BotHostGroup>
  )
}

/** Where people can reach one computer's bots, and why not when its server isn't signed in. */
function ComputerConnectors({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const t = useTranslate()
  const bots = useHostBots(computer.hostId)
  const available = useBotConnectorAvailable(computer.hostId)
  const discord = useBotDiscordRead(computer.hostId)
  const signedOut = useOrcaCloudSignedOut(computer.hostId)
  const google = useGoogleHost(botHostTarget(computer.hostId))
  const googleConnected = google.status === 'ready' && google.google.accounts.length > 0
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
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
      <ul className={SETTINGS_GROUP_LIST_CLASS}>
        {ACCOUNT_CONNECTORS.filter(
          (c) => (c.id !== 'telegram' && c.id !== 'lark' && c.id !== 'teams') || available(c)
        ).map((connector) => (
          <li
            key={connector.id}
            aria-disabled={!available(connector) || (connector.id === 'discord' && signedOut)}
            className="flex items-center gap-3 px-3 py-2.5 text-sm aria-disabled:text-muted-foreground"
          >
            <connector.Icon className="size-4 shrink-0" />
            <span className="min-w-0 grow shrink-0 basis-20 wrap-anywhere">{connector.label}</span>
            <span className="min-w-0 text-right text-settings-detail wrap-anywhere text-muted-foreground">
              {connector.id === 'discord'
                ? discordConnectorSummary(
                    discord,
                    signedOut,
                    computer.local ? null : computer.name,
                    bots
                  )
                : available(connector)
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
  const { revision, statuses } = useHostAgentCatalogRevision(computer.hostId)
  const bots = useHostBots(computer.hostId)
  const label = (agent: string) =>
    recomputeOn([revision, statuses], () => botAgentLabel(agent, computer.hostId, statuses))
  if (bots.length === 0) {
    return null
  }
  const title = t('settings.bots.title', 'Bots')
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      <SharedBotPrimary bots={bots.filter((bot) => !isOthersBot(bot))} label={label} />
      <SettingsSubsectionHeader title={title} />
      <SettingsGroupInsetList rowCount={bots.length} label={title}>
        {bots.map((bot) => (
          <SettingsInsetRow
            key={bot.id}
            icon={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
            title={bot.name}
            detail={
              othersBotText(t, bot) ??
              [
                primarySummary(bot, label),
                bot.beforeSharedPrimary ? t('settings.bots.sharedPrimary', 'Shared model') : null,
                bot.paused
                  ? t('bots.settingsPage.paused', 'Paused')
                  : t('bots.settingsPage.active', 'Active')
              ]
                .filter(Boolean)
                .join(' · ')
            }
            onOpen={isOthersBot(bot) ? undefined : () => openBotSettingsPage(botSettingsKey(bot))}
            className="text-sm"
          />
        ))}
      </SettingsGroupInsetList>
    </section>
  )
}

/** The server's own switches: its bots at all, and how they work by default. */
function ServerBotSwitches({
  hostId,
  host
}: {
  hostId: ExecutionHostId
  host: string
}): React.JSX.Element {
  const t = useTranslate()
  const { enabled, blocked, settings, change } = useServerBotsEnabled(hostId, host)
  const takesWorkChoices = useBotHostHas(hostId, BOTS_WORK_CHOICES_RUNTIME_CAPABILITY)
  return (
    <>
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
        onChange={() => void change({ botsEnabled: !enabled })}
      />
      {enabled && takesWorkChoices ? (
        <BotWorkChoiceDefaultRows
          hostId={hostId}
          settings={settings}
          onChange={(updates) => void change(updates)}
        />
      ) : null}
    </>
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

function ServerGroup({
  computer,
  canReviewUpdate
}: {
  computer: BotSettingsComputer
  canReviewUpdate: boolean
}): React.JSX.Element {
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
  if (!relayed && computer.state === 'update-needed' && canReviewUpdate) {
    return (
      <div className="space-y-1 text-settings-detail">
        <BotHostGroup icon={Server} title={computer.name} detail={null} />
        <ServerUpdateLink>{detail}</ServerUpdateLink>
      </div>
    )
  }
  return (
    <BotHostGroup icon={Server} title={computer.name} detail={detail}>
      {wake ? (
        <div className="py-4">
          <Button variant="outline" size="sm" onClick={() => void wakeRelayedWslHost(wake)}>
            {t('hosts.relayedWsl.wake', 'Wake')}
          </Button>
        </div>
      ) : null}
    </BotHostGroup>
  )
}

function LiveServerGroup({ computer }: { computer: BotSettingsComputer }): React.JSX.Element {
  const host = computer.name
  const needsBot = useBotHostNeedsBot(computer.hostId)
  return (
    <BotHostGroup icon={Server} title={host} detail={useServerAccountLine(computer)}>
      {needsBot ? (
        <p role="status" className="py-4 text-settings-detail text-muted-foreground">
          {botHostNeedsBotMessage(host)}
        </p>
      ) : null}
      <ServerBotSwitches hostId={computer.hostId} host={host} />
      <ComputerBots computer={computer} />
      <PairedHostServerAccessSwitches hostId={computer.hostId} />
      <ComputerConnectors computer={computer} />
      <GoogleAccountSettings target={botHostTarget(computer.hostId)} />
      <ComposioKeySection computer={computer} />
    </BotHostGroup>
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
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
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

type LocalServers = {
  environmentIds: string[]
  updateHosts: ReadonlySet<ExecutionHostId>
}

/** The servers this computer is paired to and the hosts of agents shared with it, each with its
 *  switch for messages to bots here. */
function LocalPairedServers(catalog: LocalServers): React.JSX.Element | null {
  const sharedIds = useSharedBotHosts().map((host) => host.environmentId)
  const { servers, setAccess } = usePairedServerAgentAccess([
    ...catalog.environmentIds,
    ...sharedIds
  ])
  // A shared agent's host reads as the sidebar names it: a rename, else its owner's computer.
  const sharedLabels = useAppStore((state) =>
    sharedIds
      .map((id) => selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(id)))
      .join('\n')
  ).split('\n')
  const labelOf = new Map(sharedIds.map((id, index) => [id, sharedLabels[index]]))
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const renames = getHostDisplayLabelOverrides({ hostSettingOverrides })
  return (
    <PairedServerAgentAccessSection
      updateHosts={catalog.updateHosts}
      servers={[...servers.values()].map((server) => {
        if (server.sharedAgentName && labelOf.get(server.environmentId)) {
          return { ...server, serverName: labelOf.get(server.environmentId)! }
        }
        const rename = renames.get(toRuntimeExecutionHostId(server.environmentId))
        return rename ? { ...server, serverName: rename } : server
      })}
      onChange={(server, allowed) => setAccess(server.environmentId, allowed)}
    />
  )
}

/** This computer's group: its connectors, Google and Composio key; its switch is at the top. */
function LocalGroup({
  computer,
  servers
}: {
  computer: BotSettingsComputer
  servers: LocalServers
}): React.JSX.Element {
  const email = useAppStoreKey('orcaProfileAuthStatus', (s) => s?.cloud?.email ?? null)
  return (
    <BotHostGroup icon={Laptop} title={computer.name} detail={email}>
      <ComputerBots computer={computer} />
      <LocalPairedServers {...servers} />
      <ComputerConnectors computer={computer} />
      <GoogleAccountSettings target={botHostTarget(computer.hostId)} />
      <ComposioKeySection computer={computer} />
    </BotHostGroup>
  )
}

export function BotComputerGroups({
  computers
}: {
  computers: readonly BotSettingsComputer[]
}): React.JSX.Element {
  const environments = useAppStoreKey('runtimeEnvironments')
  const localServers = React.useMemo(() => {
    const desktop = !isPairedWebClientWindow()
    const updateHosts = new Set<ExecutionHostId>()
    const environmentIds = environments.map((env) => {
      if (desktop && isListedRemoteServer(env) && !isEphemeralVmRuntimeEnvironment(env)) {
        updateHosts.add(toRuntimeExecutionHostId(env.id))
      }
      return env.id
    })
    return { environmentIds, updateHosts }
  }, [environments])
  return (
    <>
      {computers.map((computer) =>
        computer.local ? (
          <LocalGroup key={computer.hostId} computer={computer} servers={localServers} />
        ) : (
          <ServerGroup
            key={computer.hostId}
            computer={computer}
            canReviewUpdate={localServers.updateHosts.has(computer.hostId)}
          />
        )
      )}
    </>
  )
}
