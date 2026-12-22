// The Connect card a bot asks for with `orca bot connectors --offer`: connects in one click, and reads
// Connected however the connector got added, with the action that adds access to it.
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostConnectorStatus, useCardBot } from '@/lib/bot-catalog'
import { useBotGitHub } from '@/lib/bot-github-state'
import { slackTeamState, useBotSlack } from '@/lib/bot-slack-state'
import { connectorDescription } from '../bots/bot-connector-descriptions'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import { BOT_CONNECTORS, connectorAddAccessLabel, connectorAdded } from '../bots/bot-connectors'
import { useConnectorSetup } from '../bots/ConnectorSetupDialogs'
import { botLinearWorkspaces, botSlackApps, type Bot } from '../../../../shared/bot-types'
import {
  CONNECTOR_OFFER_NAMES,
  connectorOfferWorkspace,
  isLinkedConnectorOfferConnected,
  type ConnectorOffer,
  type ConnectorOfferSource,
  type LinkedOfferSource
} from '../../../../shared/bots/bot-connector-offer'
import { serverSignInCommand } from '../../../../shared/bots/paired-web-sign-in-copy'
import { orcaCloudNeedsSignIn } from '../../../../shared/bots/host-orca-sign-in'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'
import { NativeChatGoogleOfferCard } from './NativeChatGoogleOfferCard'
import { notReaching, ServerSignInOffer, SignInOffer } from './NativeChatSignInOffer'
import { OrcaCloudSignInLine, orcaCloudSignInReason } from '../bots/orca-cloud-sign-in'
import { useOrcaCloudNeedsSignIn } from '../bots/orca-cloud-signed-out'
import { BotConnectorsHostNotice, useServerNoticeState } from '../bots/BotConnectorsHostNotice'
import { useBotHostLabel, usePairedWebServerLabel } from '../bots/use-bot-host-label'
import { GhSignedOutLine, useGhSignedOutHost } from '../bots/github/GhSignedOutLine'

type OfferProps = {
  bot: Bot
  offer: ConnectorOffer & { source: ConnectorOfferSource }
  messageId: string
  /** Why a connected source's events still don't reach the bot (its host's sign-in), and its fix. */
  pause?: React.ReactNode
}

/** The bot's workspaces or orgs for the source, by name, as far as they are known yet. */
function SlackOffer(props: OfferProps): React.JSX.Element {
  const view = useBotSlack(props.bot)
  const names = botSlackApps(props.bot).flatMap((app) => {
    const team = view.status === 'ready' ? slackTeamState(view.slack, app.teamId) : null
    return team?.state === 'installed' && team.teamName ? [team.teamName] : []
  })
  return <OfferCard {...props} names={names} />
}

function GitHubOffer(props: OfferProps): React.JSX.Element {
  const view = useBotGitHub(props.bot.hostId)
  const ghHost = useGhSignedOutHost(props.bot.hostId, view)
  const removed = props.bot.github?.removedInstallationIds ?? []
  const names =
    props.bot.github && view.status === 'ready'
      ? view.github.installations
          .filter((entry) => !removed.includes(entry.installationId))
          .map((entry) => entry.accountLogin)
      : []
  return (
    <OfferCard
      {...props}
      names={names}
      note={ghHost ? <GhSignedOutLine host={ghHost} /> : undefined}
    />
  )
}

// How the bot can work there without the connector: as its owner.
function offerFootnote(source: ConnectorOfferSource): string | null {
  switch (source) {
    case 'github':
      return translate(
        'components.native-chat.connectorOffer.githubAsYou',
        'It can also work in GitHub as you, through your gh login.'
      )
    case 'linear':
      return translate(
        'components.native-chat.connectorOffer.linearAsYou',
        'It can also work in Linear as you, through your own Linear sign-in in Orca.'
      )
    case 'slack':
    case 'google':
      return null
  }
}

function OfferCard({
  bot,
  offer,
  messageId,
  names,
  pause,
  note
}: OfferProps & {
  names: readonly string[]
  /** In place of where it is connected, while something on its host keeps part of it from working. */
  note?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const answering = useNativeChatOffer(bot.id, messageId)
  const setup = useConnectorSetup(bot)
  const connector = BOT_CONNECTORS.find((entry) => entry.id === offer.source)
  const workspace = connectorOfferWorkspace(offer.source, offer.workspace)
  const connected =
    offer.source === 'google'
      ? connectorAdded(bot, offer.source)
      : isLinkedConnectorOfferConnected(
          bot,
          { source: offer.source, workspace: offer.workspace },
          names
        )
  const label = connector?.label ?? offer.source
  // Connected, but its host's sign-in keeps the events away: never reads as done.
  const paused = connected && pause != null
  const footnote = offerFootnote(offer.source)
  const addsWorkspace = workspace !== undefined && connectorAdded(bot, offer.source)
  const actionLabel = addsWorkspace
    ? offer.source === 'github'
      ? t('components.native-chat.connectorOffer.addOrg', 'Add org')
      : t('components.native-chat.connectorOffer.addWorkspace', 'Add workspace')
    : t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
        service: label
      })
  const footer = connected ? (
    // Connected still adds access: GitHub repositories or organizations, or another workspace.
    offer.source === 'google' ? undefined : (
      <NativeChatCardActions>
        <Button type="button" variant="outline" size="sm" onClick={() => setup.start(offer.source)}>
          {connectorAddAccessLabel(offer.source)}
        </Button>
      </NativeChatCardActions>
    )
  ) : (
    <NativeChatOfferActions offer={answering}>
      <Button type="button" size="sm" onClick={() => setup.start(offer.source, { workspace })}>
        {actionLabel}
      </Button>
    </NativeChatOfferActions>
  )
  return (
    <NativeChatCardFrame
      avatar={
        <span className="mt-0.5">
          <BotAppBrandLogo app={connector ?? { id: offer.source }} />
        </span>
      }
      heading={t('components.native-chat.connectorOffer.heading', 'Connect a service')}
      status={
        paused ? (
          <NativeChatCardStatus tone="warning">
            {t('components.native-chat.connectorOffer.pausedStatus', 'Paused')}
          </NativeChatCardStatus>
        ) : connected ? (
          <NativeChatCardStatus tone="success">
            {t('components.native-chat.connectorOffer.connected', 'Connected')}
          </NativeChatCardStatus>
        ) : null
      }
      title={workspace ? `${label} · ${workspace}` : label}
      footer={footer}
    >
      {paused ? (
        <div className="mt-0.5">{pause}</div>
      ) : connected ? (
        (note ??
        (names.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('components.native-chat.connectorOffer.connectedIn', 'Connected in {{places}}', {
              places: names.join(', ')
            })}
          </p>
        ) : null))
      ) : (
        <>
          <p className="mt-0.5">{connectorDescription(offer.source)}</p>
          {footnote ? <p className="mt-0.5 text-xs text-muted-foreground">{footnote}</p> : null}
        </>
      )}
      {setup.dialogs}
    </NativeChatCardFrame>
  )
}

/**
 * A server bot's connected source whose events don't reach it: the server's notice, or, when its link
 * to Orca Cloud is down with no notice of its own (refused, or stopped while signed in), why.
 */
function ServerOffer(props: OfferProps): React.JSX.Element {
  const t = useTranslate()
  const host = useBotHostLabel(props.bot.hostId)
  const { state, connector } = useServerNoticeState(props.bot.hostId, props.bot)
  // An older server's update notice doesn't mean its events stopped.
  const noticed = state !== null && state.kind !== 'update-needed'
  const linkDown = connector !== undefined && connector !== 'ok'
  const pause =
    host === null ? undefined : noticed ? (
      <BotConnectorsHostNotice bot={props.bot} />
    ) : linkDown ? (
      <p className="text-xs text-muted-foreground">{notReaching(props.bot.name, t)}</p>
    ) : undefined
  return <SourceOffer {...props} pause={pause} />
}

/** This computer's bot while it isn't signed in to Orca Cloud: its events wait on this sign-in. */
function LocalOffer(
  props: OfferProps & { offer: { source: LinkedOfferSource } }
): React.JSX.Element {
  const needsSignIn = useOrcaCloudNeedsSignIn()
  return (
    <SourceOffer
      {...props}
      pause={
        needsSignIn ? (
          <OrcaCloudSignInLine text={orcaCloudSignInReason(props.offer.source)} />
        ) : undefined
      }
    />
  )
}

function SourceOffer(props: OfferProps): React.JSX.Element {
  switch (props.offer.source) {
    case 'slack':
      return <SlackOffer {...props} />
    case 'github':
      return <GitHubOffer {...props} />
    case 'google':
      return <NativeChatGoogleOfferCard bot={props.bot} messageId={props.messageId} />
    case 'linear':
      return (
        <OfferCard
          {...props}
          names={botLinearWorkspaces(props.bot).map((entry) => entry.workspaceName)}
        />
      )
  }
}

export function NativeChatConnectorOfferCard({
  offer,
  messageId,
  fallback
}: {
  offer: ConnectorOffer
  messageId: string
  /** The host's line, for a bot this window doesn't list. */
  fallback: string
}): React.JSX.Element {
  const t = useTranslate()
  const pairedServer = usePairedWebServerLabel()
  const localNeedsSignIn = useOrcaCloudNeedsSignIn()
  // The bot on the host this chat runs on: ids are random per host, so another host's may match.
  const { bot } = useCardBot(offer.botId)
  const hostConnectorStatus = useBotHostConnectorStatus(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  if (!bot) {
    return <p className="text-sm text-chat-foreground-faint">{fallback}</p>
  }
  // The paired server's name and sign-in command only fit the bots on that server.
  const server = bot.hostId === LOCAL_EXECUTION_HOST_ID ? pairedServer : null
  // Paired web reads the server's bots.list state; desktop still reads this computer's sign-in state.
  const needsSignIn = server ? orcaCloudNeedsSignIn(hostConnectorStatus) : localNeedsSignIn
  if (server && needsSignIn && (offer.signIn || offer.source === 'webhook')) {
    return (
      <p className="text-sm text-chat-foreground-faint">
        {offer.source === 'webhook'
          ? t(
              'bots.cloudSignIn.webhooksPairedWebChat',
              'Webhooks need Orca sign-in. On {{host}}, run `{{command}}`, then tell {{bot}}.',
              { host: server, command: serverSignInCommand(hostConnectorStatus), bot: bot.name }
            )
          : t(
              'bots.cloudSignIn.eventsPairedWebChat',
              '{{source}} events need Orca sign-in. On {{host}}, run `{{command}}`, then tell {{bot}}.',
              {
                source: CONNECTOR_OFFER_NAMES[offer.source],
                host: server,
                command: serverSignInCommand(hostConnectorStatus),
                bot: bot.name
              }
            )}
      </p>
    )
  }
  if (offer.signIn || offer.source === 'webhook') {
    // Sign in here signs in only this desktop; another host's bot keeps the host's own line.
    return bot.hostId === LOCAL_EXECUTION_HOST_ID ? (
      <SignInOffer bot={bot} offer={offer} messageId={messageId} />
    ) : (
      <ServerSignInOffer bot={bot} offer={offer} messageId={messageId} fallback={fallback} />
    )
  }
  const source = offer.source
  // Google's events come from the host's own Google sign-in, not through Orca Cloud.
  if (source === 'google') {
    return <NativeChatGoogleOfferCard bot={bot} messageId={messageId} />
  }
  const props = { bot, offer: { ...offer, source }, messageId }
  return bot.hostId === LOCAL_EXECUTION_HOST_ID ? (
    <LocalOffer {...props} />
  ) : (
    <ServerOffer {...props} />
  )
}
