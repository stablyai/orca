// Linked accounts for a host's Orca account: this computer's, or a paired server's (`hostName`).
import { toast } from 'sonner'
import { botTeamsCompanies, type Bot } from '#shared/bot-types'
import { Button } from '@/components/ui/button'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { connectorTripErrorMessage } from '@/components/bots/connectors/connector-trip-copy'
import { useHostBots } from '@/lib/bot-catalog'
import { connectorLinksCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotDiscord, useBotDiscord } from '@/lib/bot-discord-state'
import { refreshBotGitHub } from '@/lib/bot-github-state'
import { refreshBotLinear } from '@/lib/bot-linear-state'
import { refreshBotTeams } from '@/lib/bot-teams-state'
import {
  cancelConnectorConnect,
  startConnectorConnect,
  useConnectorConnect
} from '@/lib/connector-connect-state'
import { refreshConnectorLinks, useConnectorLinks } from '@/lib/connector-links-state'
import { BOT_DISCORD_OFF } from '../../../../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_SIGN_IN_OFF } from '../../../../../../shared/connector-bot-slack-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ConnectorConnectSource } from '../../../../../../shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_LINK_SOURCES,
  type ConnectorLink,
  type ConnectorLinkSource
} from '../../../../../../shared/connectors/connector-links-contract'
import { LinkedAccountsList, type LinkedAccountsTrip } from './LinkedAccountsList'
import { withTeamsPlaces } from './teams-link-places'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useServerBotsEnabled } from '@/components/settings/bots/use-server-bots-enabled'

function linksErrorMessage(code: string, hostName: string | null): string {
  switch (code) {
    case 'signed_out':
      return hostName
        ? translate('settings.linkedAccounts.signedOutOnHost', 'Sign {{host}} in to Orca again.', {
            host: hostName
          })
        : translate('settings.linkedAccounts.signedOut', 'Sign in to Orca again.')
    case 'cloud_unreachable':
      return translate(
        'settings.linkedAccounts.unreachable',
        'Orca Cloud could not be reached. Check your connection and try again.'
      )
    default:
      return translate('bots.errors.generic', 'Something went wrong. Try again.')
  }
}

/** A link or unlink changes what the source's own settings show too. */
function refreshSource(
  hostId: ExecutionHostId,
  source: ConnectorLinkSource,
  bots: readonly Bot[]
): Promise<unknown> {
  // A company's bots answer nobody until their owner is linked there.
  if (source === 'teams') {
    return Promise.all(
      bots
        .filter((bot) => botTeamsCompanies(bot).length > 0)
        .map(({ id }) => refreshBotTeams({ hostId, id }))
    )
  }
  if (source === 'linear') {
    return refreshBotLinear(hostId)
  }
  if (source === 'github') {
    return refreshBotGitHub(hostId)
  }
  if (source === 'discord') {
    return refreshBotDiscord(hostId)
  }
  return Promise.resolve()
}

function useTrip(
  hostId: ExecutionHostId,
  source: Exclude<ConnectorConnectSource, 'teams'>,
  hostName: string | null
): LinkedAccountsTrip {
  const view = useConnectorConnect(hostId, source)
  // A paired web window can't open the provider's page where the host's return reaches.
  if (isPairedWebClientWindow()) {
    return null
  }
  if (view.status !== 'failed') {
    return { waiting: view.status === 'waiting', error: null, canLink: true }
  }
  return {
    waiting: false,
    error: connectorTripErrorMessage(source, view.error, hostName),
    // A cloud from before Sign in with Slack or with Discord off: no Link to offer.
    canLink: view.error !== BOT_SLACK_SIGN_IN_OFF && view.error !== BOT_DISCORD_OFF
  }
}

type LinkedAccountsProps = { hostId: ExecutionHostId; hostName: string | null }

/** Hidden, and never asks the host, until this account's Orca Cloud takes shares. */
export function LinkedAccountsSettings(props: LinkedAccountsProps): React.JSX.Element | null {
  return useTeamSharingOffered() ? <LinkedAccountsGate {...props} /> : null
}

/** Shown once this host's bots are on (bots.links.* refuses while off), or if it can't say. */
function LinkedAccountsGate(props: LinkedAccountsProps): React.JSX.Element | null {
  const { enabled, unreadable } = useServerBotsEnabled(props.hostId, props.hostName ?? '')
  return enabled === true || unreadable ? <LinkedAccountsSection {...props} /> : null
}

function LinkedAccountsSection({
  hostId,
  hostName
}: LinkedAccountsProps): React.JSX.Element | null {
  const t = useTranslate()
  const view = useConnectorLinks(hostId)
  // Read only for what a Teams link needs.
  const bots = useHostBots(
    hostId,
    view.status === 'ready' && view.links.some(({ source }) => source === 'teams')
  )
  const discordView = useBotDiscord(hostId)
  // Linking alone grants no install or turn-on; show whenever cloud Discord is active (one gate to flip if restricted to allowlist).
  const discordLinkAllowed = discordView.status === 'ready'
  const rawDiscordTrip = useTrip(hostId, 'discord', hostName)
  const trips = {
    slack: useTrip(hostId, 'slack', hostName),
    github: useTrip(hostId, 'github', hostName),
    linear: useTrip(hostId, 'linear', hostName),
    discord:
      rawDiscordTrip && !discordLinkAllowed
        ? { ...rawDiscordTrip, canLink: false }
        : rawDiscordTrip,
    // Linked by pressing "It's me" in Teams, never from here.
    teams: null
  } satisfies Record<ConnectorLinkSource, LinkedAccountsTrip>

  if (view.status === 'off' || view.status === 'loading') {
    return null
  }
  if (view.status === 'failed') {
    return (
      <SettingsGroup title={t('settings.linkedAccounts.title', 'Linked accounts')}>
        <div className="flex items-center gap-3 py-3">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {linksErrorMessage(view.error, hostName)}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refreshConnectorLinks(hostId)}>
            {t('settings.linkedAccounts.retry', 'Try again')}
          </Button>
        </div>
      </SettingsGroup>
    )
  }

  // A second account of a service lets the person pick another one there.
  const link = (source: ConnectorLinkSource): void => {
    if (source === 'teams') {
      return
    }
    const another = view.links.some((entry) => entry.source === source)
    void startConnectorConnect(hostId, source, {
      switchAccount: another,
      ...(hostId !== LOCAL_EXECUTION_HOST_ID ? { destination: 'regular' } : {})
    })
  }
  const cancel = (source: ConnectorLinkSource): void => cancelConnectorConnect(hostId, source)
  // The list confirms in place before it asks to unlink.
  const unlink = async (entry: ConnectorLink): Promise<void> => {
    const result = await connectorLinksCalls(hostId).unlink({
      source: entry.source,
      workspaceId: entry.workspaceId,
      userId: entry.userId
    })
    // Already gone reads the same as unlinked: the list is read again either way.
    if (!result.ok && result.error !== 'not_linked') {
      toast.error(linksErrorMessage(result.error, hostName))
    }
    await Promise.all([refreshConnectorLinks(hostId), refreshSource(hostId, entry.source, bots)])
  }

  const showDiscord = discordLinkAllowed || view.links.some((entry) => entry.source === 'discord')
  const sources = showDiscord
    ? CONNECTOR_LINK_SOURCES
    : CONNECTOR_LINK_SOURCES.filter((source) => source !== 'discord')

  return (
    <LinkedAccountsList
      sources={sources}
      links={withTeamsPlaces(view.links, bots)}
      trips={trips}
      onLink={link}
      onCancel={cancel}
      onUnlink={(entry) => void unlink(entry)}
    />
  )
}
