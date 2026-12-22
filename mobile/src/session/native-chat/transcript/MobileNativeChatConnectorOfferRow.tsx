import {
  CONNECTOR_OFFER_NAMES,
  connectorOfferWorkspace,
  isLinkedConnectorOfferConnected,
  type ConnectorOffer,
  type ConnectorOfferSource
} from '../../../../../src/shared/bots/bot-connector-offer'
import { useHostBotById, useHostBotsEntry } from '../../../bots/host-bot-store'
import { useBotPanelOpener } from '../../../bots/bot-item-open'
import type { ConnectorPage } from '../../../bots/connectors/connector-pages'
import type { PhoneBot } from '../../../bots/host-bots-operations'
import { useMobileBotCardHost } from './bot-cards/mobile-bot-card-host'
import {
  MobileBotCardCapsule,
  MobileBotCardFrame,
  MobileBotCardMeta
} from './bot-cards/MobileBotCardFrame'
import { MobileBotCardBlocker, MobileBotCardFooter } from './bot-cards/MobileBotCardParts'
import { MobileGoogleSetupOnComputer } from './bot-cards/MobileGoogleSetupCardParts'
import { useMobileBotOfferAnswer } from './bot-cards/use-mobile-bot-offer-answer'
import { MobileConnectorLogo } from '../../../bots/MobileConnectorSourceIcon'
import { MobileGhSignedOutLine } from '../../../bots/connectors/MobileGhSignedOutLine'
import { usePhoneGitHubAccount } from '../../../bots/connectors/use-phone-connector-account'
import { ghSignedOut } from '../../../../../src/shared/connector-bot-github-contract'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

type ConnectorCardOffer = ConnectorOffer & { source: ConnectorOfferSource }

/** A card for a connector; a sign-in or webhook offer is painted as its plain text line. */
export function isConnectorCardOffer(offer: ConnectorOffer): offer is ConnectorCardOffer {
  return !offer.signIn && offer.source !== 'webhook'
}

/** As the desktop's card: Slack and Linear cards are always unscoped; GitHub org names are read on the computer. */
export function connectorOfferConnected(bot: PhoneBot | null, offer: ConnectorCardOffer): boolean {
  // The phone can't see the computer's Google sign-in, so the owner's toggle is all it reads.
  if (offer.source === 'google') {
    return bot?.google === true
  }
  if (!bot) {
    return false
  }
  return isLinkedConnectorOfferConnected(
    {
      slack: bot.slack ?? null,
      slackApps: bot.slackApps,
      linear: bot.linear ?? null,
      linearWorkspaces: bot.linearWorkspaces,
      github: bot.github ?? null
    },
    { source: offer.source, workspace: offer.workspace }
  )
}

// As the desktop's card, AddConnectorDialog's line for the source.
function connectorDescription(t: Translate, source: ConnectorOfferSource): string {
  switch (source) {
    case 'slack':
      return t(
        'bots.connectorOffer.slack',
        'Chat with the bot from Slack channels and direct messages.'
      )
    case 'google':
      return t(
        'bots.connectorOffer.google',
        'Let the bot work in your Gmail, Calendar and Drive, and start automations on new mail.'
      )
    case 'linear':
      return t(
        'bots.connectorOffer.linear',
        'Hand the bot issues by @mentioning or assigning it, and start automations on Linear events.'
      )
    case 'github':
      return t(
        'bots.connectorOffer.github',
        'Hand the bot work by @mentioning it, and start automations on GitHub events.'
      )
  }
}

const LIST: ConnectorPage = { kind: 'list' }

/** Where the desktop card's Connect (or add access) goes on the phone: the source's setup page, or for a
 *  GitHub already linked, Add a connector, whose GitHub row adds another organization. */
function connectPage(source: ConnectorOfferSource, bot: PhoneBot | null): ConnectorPage {
  switch (source) {
    case 'slack':
      return { kind: 'slack-setup', teamId: undefined, from: LIST }
    case 'linear':
      return { kind: 'linear-setup', workspaceId: undefined, from: LIST }
    case 'github':
      return bot?.github ? { kind: 'add' } : { kind: 'github-setup', from: LIST }
    case 'google':
      return { kind: 'google-connect', from: LIST }
  }
}

/** A bot's Connect card. Connect opens the source's setup in the bot's Settings; Not now answers it here.
 *  Once the bot has the connector, it says so, or that it's paused while its host is signed out. With no
 *  panel to open (an older host), the card says to connect on the computer. */
export function MobileNativeChatConnectorOfferRow({
  offer,
  cardId,
  fontScale
}: {
  offer: ConnectorCardOffer
  cardId: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const bot = useHostBotById(offer.botId)
  const answer = useMobileBotOfferAnswer(offer.botId, cardId)
  const name = CONNECTOR_OFFER_NAMES[offer.source]
  const connected = connectorOfferConnected(bot, offer)
  // The offer is in the bot's own chat, so the chat's host runs it. Google events don't go through Orca Cloud.
  const host = useMobileBotCardHost()
  const cloudStatus = useHostBotsEntry(host?.hostKey ?? null)?.connectorStatus
  const paused = connected && offer.source !== 'google' && cloudStatus === 'signed-out'
  // The host's GitHub read, shared with its Connectors pages, says whether its gh is signed in.
  const github = usePhoneGitHubAccount(
    host?.client ?? null,
    host?.hostKey ?? '',
    connected && offer.source === 'github',
    0
  )
  const ghOut =
    offer.source === 'github' && github.view.status === 'ready' && ghSignedOut(github.view.value)
  const panel = useBotPanelOpener(offer.botId)
  const openSetup = panel ? () => panel.open({ settings: connectPage(offer.source, bot) }) : null
  const workspace = connectorOfferWorkspace(offer.source, offer.workspace)
  // As the desktop: a GitHub offer naming an org for a bot already on GitHub adds that org.
  const addsWorkspace =
    workspace !== undefined && connectorOfferConnected(bot, { ...offer, workspace: undefined })
  const connectLabel = addsWorkspace
    ? offer.source === 'github'
      ? t('bots.connectors.addOrg', 'Add org')
      : t('bots.connectors.addWorkspace', 'Add workspace')
    : t('bots.connectorOffer.connect', 'Connect {{service}}', { service: name })
  const meta = (text: string) => (
    <MobileBotCardMeta fontScale={fontScale} lines={3}>
      {text}
    </MobileBotCardMeta>
  )
  const addsAccess = offer.addAccess === true && offer.source !== 'google'
  const title = workspace ? `${name} · ${workspace}` : name
  if (connected && !paused && !ghOut && !addsAccess) {
    return (
      <MobileBotCardCapsule
        label={t('bots.connectorOffer.connectedCapsule', '{{service}} connected', {
          service: title
        })}
        fontScale={fontScale}
      />
    )
  }
  // A dismissal the bot may not have heard keeps the card, which says so.
  if (!connected && answer.dismissed && !answer.error) {
    return (
      <MobileBotCardCapsule
        label={t('bots.connectorOffer.dismissedCapsule', '{{service}} not now', { service: title })}
        fontScale={fontScale}
      />
    )
  }
  return (
    <MobileBotCardFrame
      tile={<MobileConnectorLogo source={offer.source} size={18} />}
      title={title}
      why={
        connected
          ? t('bots.connectorOffer.connected', 'Connected')
          : connectorDescription(t, offer.source)
      }
      footer={
        connected ? (
          addsAccess && openSetup && !paused ? (
            <MobileBotCardFooter
              actions={[
                {
                  label:
                    offer.source === 'github'
                      ? t('bots.connectors.addGitHubAccess', 'Add repositories or organizations')
                      : t('bots.connectors.addAnotherWorkspace', 'Add another workspace'),
                  onPress: openSetup
                }
              ]}
              fontScale={fontScale}
            />
          ) : null
        ) : (
          <MobileBotCardFooter
            quiet={!openSetup}
            actions={[
              openSetup ? { label: connectLabel, onPress: openSetup } : null,
              {
                label: t('chat.botCards.offer.notNow', 'Not now'),
                disabled: !answer.ready || answer.dismissed,
                onPress: answer.dismiss
              }
            ]}
            fontScale={fontScale}
          />
        )
      }
      fontScale={fontScale}
    >
      {paused ? (
        <MobileBotCardBlocker
          tone="amber"
          text={t('bots.connectorOffer.paused', 'Paused until {{host}} signs in to Orca.', {
            host: host?.hostLabel
          })}
          fontScale={fontScale}
        />
      ) : connected ? (
        <>
          {ghOut && host ? (
            <MobileGhSignedOutLine host={host.hostLabel} card={{ fontScale }} />
          ) : null}
          {addsAccess && !openSetup
            ? meta(
                offer.source === 'github'
                  ? t(
                      'bots.connectorOffer.addGitHubAccess',
                      'Add repositories or organizations in Orca on your computer, from the card in this chat.'
                    )
                  : t(
                      'bots.connectorOffer.addWorkspace',
                      'Add another workspace in Orca on your computer, from the card in this chat.'
                    )
              )
            : null}
        </>
      ) : (
        <>
          {openSetup ? null : (
            <MobileGoogleSetupOnComputer
              text={t(
                'bots.connectorOffer.onComputer',
                'Connect it in Orca on your computer, from the card in this chat.'
              )}
              fontScale={fontScale}
            />
          )}
          {answer.error ? (
            <MobileBotCardBlocker tone="red" text={answer.error} fontScale={fontScale} />
          ) : null}
        </>
      )}
    </MobileBotCardFrame>
  )
}
