// The Connect card a bot asks for with `orca bot connectors --offer`: connects in one click, and reads
// Connected however the connector got added, with the action that adds access to it.
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useCardBot } from '@/lib/bot-catalog'
import { connectorBrowserChoices } from '@/lib/connector-page-browser-policy'
import { useBotGitHub } from '@/lib/bot-github-state'
import { slackTeamState, useBotSlack } from '@/lib/bot-slack-state'
import { connectorDescription } from '../bots/connectors/bot-connector-descriptions'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import {
  BOT_CONNECTORS,
  connectorAddAccessLabel,
  connectorAdded
} from '../bots/connectors/bot-connectors'
import { ConnectorPageBrowserPicker } from '../bots/connectors/ConnectorPageBrowserPicker'
import { useConnectorSetup } from '../bots/connectors/ConnectorSetupDialogs'
import { botLinearWorkspaces, botSlackApps, type Bot } from '../../../../shared/bot-types'
import {
  connectorOfferWorkspace,
  isLinkedConnectorOfferConnected,
  type ConnectorOffer,
  type ConnectorOfferSource,
  type LinkedOfferSource
} from '../../../../shared/bots/connectors/bot-connector-offer'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'
import { NativeChatGoogleOfferCard } from './NativeChatGoogleOfferCard'
import { NativeChatGitHubReposOffer } from './NativeChatGitHubReposOffer'
import { notReaching, ServerSignInOffer, SignInOffer } from './NativeChatSignInOffer'
import { OrcaCloudSignInLine, orcaCloudSignInReason } from '../bots/connectors/orca-cloud-sign-in'
import { useOrcaCloudNeedsSignIn } from '../bots/connectors/orca-cloud-signed-out'
import {
  BotConnectorsHostNotice,
  useServerNoticeState
} from '../bots/connectors/BotConnectorsHostNotice'
import { useBotHostLabel } from '../bots/hosts/use-bot-host-label'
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
  const answering = useNativeChatOffer(bot.id, messageId, offer.source)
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
  const title = workspace ? `${label} · ${workspace}` : label
  // Its sign-in starts right from the card, so the card asks which browser opens it.
  const onGitHub = offer.source === 'github' && bot.github !== null
  const addButton = !onGitHub ? null : (
    <div
      className={cn(
        'flex self-stretch py-0! [&_button]:h-auto [&_button]:min-h-8 @max-[280px]/card:[&_.lucide-external-link]:hidden',
        connected ? 'min-w-0' : 'min-w-max'
      )}
    >
      <ConnectorPageBrowserPicker
        bot={bot}
        service={label}
        label={
          connected ? (
            <>
              <span className="@max-[340px]/card:hidden">{connectorAddAccessLabel('github')}</span>
              <span className="hidden @max-[340px]/card:inline">
                {t('components.native-chat.connectorOffer.addOrg', 'Add org')}
              </span>
            </>
          ) : (
            actionLabel
          )
        }
        size="sm"
        variant={connected ? 'outline' : 'default'}
        choices={connectorBrowserChoices('loopback', { hostId: bot.hostId, pairedFallback: true })}
        onChoose={(destination) =>
          setup.start('github', { workspace: connected ? undefined : workspace, destination })
        }
      />
    </div>
  )
  // Linear and GitHub sign in as the owner.
  const ownerOnly = bot.shareViewer && (offer.source === 'linear' || offer.source === 'github')
  const footer = ownerOnly ? (
    connected ? undefined : (
      <NativeChatOfferActions offer={answering} />
    )
  ) : addButton ? (
    connected ? (
      <NativeChatCardActions>{addButton}</NativeChatCardActions>
    ) : (
      <NativeChatOfferActions offer={answering}>{addButton}</NativeChatOfferActions>
    )
  ) : connected ? (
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
      label={title}
      heading={
        onGitHub ? (
          <span className="text-sm font-semibold text-foreground">
            {footnote && !connected ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {title}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {footnote}
                </TooltipContent>
              </Tooltip>
            ) : (
              title
            )}
          </span>
        ) : (
          t('components.native-chat.connectorOffer.heading', 'Connect a service')
        )
      }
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
      title={onGitHub ? undefined : title}
      footer={footer}
    >
      {paused ? (
        <div className="mt-0.5">{pause}</div>
      ) : connected ? (
        (note ??
        (names.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {onGitHub
              ? names.join(', ')
              : t('components.native-chat.connectorOffer.connectedIn', 'Connected in {{places}}', {
                  places: names.join(', ')
                })}
          </p>
        ) : null))
      ) : (
        <>
          <p className="mt-0.5">{connectorDescription(offer.source)}</p>
          {footnote && !onGitHub ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{footnote}</p>
          ) : null}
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
  // The bot on the host this chat runs on: ids are random per host, so another host's may match.
  const { bot } = useCardBot(offer.botId)
  if (!bot) {
    return <p className="text-sm text-chat-foreground-faint">{fallback}</p>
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
  if (source === 'github' && offer.repos?.length) {
    return <NativeChatGitHubReposOffer bot={bot} repos={offer.repos} />
  }
  const props = { bot, offer: { ...offer, source }, messageId }
  return bot.hostId === LOCAL_EXECUTION_HOST_ID ? (
    <LocalOffer {...props} />
  ) : (
    <ServerOffer {...props} />
  )
}
