import { useState } from 'react'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError } from '../../../platform/haptics/haptics'
import {
  CONNECTOR_OFFER_NAMES,
  connectorOfferWorkspace,
  isLinkedConnectorOfferConnected,
  type ConnectorOffer,
  type ConnectorOfferSource
} from '#shared/bots/connectors/bot-connector-offer'
import { useHostBotById, useHostBotsEntry } from '../../../bots/core/host-bot-store'
import { useBotPanelOpener } from '../../../bots/items/bot-item-open'
import { botLinearWorkspaces } from '#shared/bot-types'
import type { ConnectorPage } from '../../../bots/connectors/connector-pages'
import type { PhoneBot } from '../../../bots/core/host-bots-operations'
import { useMobileBotCardHost } from './bot-cards/mobile-bot-card-host'
import { CHAT_CARD_ICON } from './kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from './kit/MobileNativeChatCard'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from './kit/MobileNativeChatNotificationRow'
import { MobileNativeChatSettledLine } from './kit/MobileNativeChatSettledLine'
import { useMobileBotOfferAnswer } from './bot-cards/use-mobile-bot-offer-answer'
import { MobileConnectorLogo } from '../../../bots/connectors/MobileConnectorSourceIcon'
import { GH_AUTH_LOGIN } from '../../../bots/connectors/MobileGitHubSignInLine'
import { usePhoneGitHubAccount } from '../../../bots/connectors/use-phone-connector-account'
import { ghSignedOut } from '#shared/connector-bot-github-contract'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

type ConnectorCardOffer = ConnectorOffer & { source: ConnectorOfferSource }

/** A card for a connector; a sign-in or webhook offer is painted as its plain text line. */
export function isConnectorCardOffer(offer: ConnectorOffer): offer is ConnectorCardOffer {
  return !offer.signIn && offer.source !== 'webhook'
}

/** As the desktop's card: Slack and Linear cards are always unscoped; GitHub org names are read on the computer. */
function connectorOfferConnected(bot: PhoneBot | null, offer: ConnectorCardOffer): boolean {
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

/** Whether an older host's Slack or Linear offer (a workspace, no `addAccess`) may still have it to add:
 *  Linear's are matched by name; the phone doesn't know Slack's. */
function namesUnaddedWorkspace(bot: PhoneBot | null, offer: ConnectorCardOffer): boolean {
  const wanted = offer.workspace?.toLowerCase()
  if (!bot || !wanted || (offer.source !== 'slack' && offer.source !== 'linear')) {
    return false
  }
  return (
    offer.source === 'slack' ||
    !botLinearWorkspaces(bot).some(
      (entry) =>
        entry.workspaceName.toLowerCase() === wanted || entry.urlKey?.toLowerCase() === wanted
    )
  )
}

/** What connecting it gets you. */
function connectorGives(t: Translate, source: ConnectorOfferSource, bot: string): string {
  switch (source) {
    case 'slack':
      return t('bots.connectorOffer.slackWhy', 'Message {{bot}} from Slack.', { bot })
    case 'google':
      return t(
        'bots.connectorOffer.googleWhy',
        'So {{bot}} can use your mail, calendar and files.',
        {
          bot
        }
      )
    case 'linear':
      return t('bots.connectorOffer.linearWhy', 'Give {{bot}} issues from Linear.', { bot })
    case 'github':
      return t('bots.connectorOffer.githubWhy', 'Mention {{bot}} on issues and pull requests.', {
        bot
      })
  }
}

/** Linear and GitHub sign in as the owner, so a teammate can't connect them. */
const signsInAsOwner = (bot: PhoneBot | null, source: ConnectorOfferSource): boolean =>
  Boolean(bot?.shareViewer) && (source === 'linear' || source === 'github')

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
  const answer = useMobileBotOfferAnswer(offer.botId, cardId, offer.source)
  const clipboard = useClipboardWriter()
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null)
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
    connected &&
    offer.source === 'github' &&
    github.view.status === 'ready' &&
    ghSignedOut(github.view.value)
  const panel = useBotPanelOpener(offer.botId)
  const ownerOnly = signsInAsOwner(bot, offer.source)
  const openSetup =
    panel && !ownerOnly ? () => panel.open({ settings: connectPage(offer.source, bot) }) : null
  const workspace = connectorOfferWorkspace(offer.source, offer.workspace)
  // As the desktop: a GitHub offer naming an org for a bot already on GitHub adds that org.
  const addsWorkspace =
    workspace !== undefined && connectorOfferConnected(bot, { ...offer, workspace: undefined })
  const addsAccess = offer.addAccess === true && offer.source !== 'google' && !ownerOnly
  const mayAddWorkspace = !answer.dismissed && namesUnaddedWorkspace(bot, offer)
  const named = workspace ? `${name} · ${workspace}` : name
  const mark = <MobileConnectorLogo source={offer.source} size={NOTIFICATION_MARK} />
  const icon = <MobileConnectorLogo source={offer.source} size={CHAT_CARD_ICON} />
  if (paused) {
    // Its fix is on the computer, so it is a line.
    return (
      <MobileNativeChatNotificationRow
        leading={mark}
        title={named}
        warning={t('bots.connectorOffer.paused', 'Paused until {{host}} signs in to Orca.', {
          host: host?.hostLabel
        })}
        wraps
        fontScale={fontScale}
      />
    )
  }
  if (ghOut && host) {
    const title = t('bots.connectorOffer.ghSignedOut', 'GitHub is signed out on {{host}}', {
      host: host.hostLabel
    })
    return (
      <MobileNativeChatCard
        step="signed-out"
        icon={icon}
        title={title}
        text={t('bots.connectorOffer.ghRunLogin', 'Run gh auth login there.')}
        problem={
          copyResult === 'failed'
            ? {
                tone: 'red',
                text: t('bots.settings.copyFailed', 'Couldn’t copy'),
                keepText: true
              }
            : null
        }
        later={{ label: title, icon: mark }}
        actions={[
          {
            label:
              copyResult === 'copied'
                ? t('chat.botCards.webhook.copied', 'Copied')
                : t('bots.connectorOffer.copyCommand', 'Copy command'),
            onPress: () =>
              void clipboard.writeText(GH_AUTH_LOGIN).then(
                () => setCopyResult('copied'),
                () => {
                  triggerError()
                  setCopyResult('failed')
                }
              )
          },
          addsAccess &&
            openSetup && {
              label: t('bots.connectorOffer.addAccess', 'Add access'),
              accessibilityLabel: t(
                'bots.connectors.addGitHubAccess',
                'Add repositories or organizations'
              ),
              onPress: openSetup
            }
        ]}
        fontScale={fontScale}
      />
    )
  }
  // Orca on the computer connects it where this phone has no page for it.
  const elsewhere =
    openSetup || ownerOnly
      ? null
      : t('chat.botCards.google.connect.inOrca', 'In Orca on your computer')
  if (connected && addsAccess) {
    return (
      <MobileNativeChatCard
        step="add"
        icon={icon}
        title={t('bots.connectorOffer.addMore', 'Give {{bot}} more of {{service}}', {
          bot: bot?.name ?? '',
          service: name
        })}
        text={
          elsewhere ??
          (offer.source === 'github'
            ? t('bots.connectorOffer.moreGitHub', 'More repositories or organizations')
            : t('bots.connectorOffer.moreWorkspaces', 'Another workspace'))
        }
        later={{ label: mobileNativeChatSavedForLater(t, name), icon: mark }}
        actions={[openSetup && { label: t('bots.tools.addButton', 'Add'), onPress: openSetup }]}
        fontScale={fontScale}
      />
    )
  }
  return (
    <MobileNativeChatCard
      icon={icon}
      title={
        workspace
          ? `${t('bots.connectorOffer.connect', 'Connect {{service}}', { service: name })} · ${workspace}`
          : t('bots.connectorOffer.connect', 'Connect {{service}}', { service: name })
      }
      text={elsewhere ?? connectorGives(t, offer.source, bot?.name ?? '')}
      problem={answer.error ? { tone: 'red', text: answer.error } : null}
      later={{
        label: mobileNativeChatSavedForLater(t, named),
        icon: mark,
        closed: answer.dismissed,
        disabled: !answer.ready,
        onClose: answer.dismissed ? undefined : answer.dismiss
      }}
      actions={[
        openSetup && {
          label: addsWorkspace
            ? t('bots.tools.addButton', 'Add')
            : t('tasks.tasksCreateDrawers.connect', 'Connect'),
          accessibilityLabel: addsWorkspace
            ? offer.source === 'github'
              ? t('bots.connectors.addOrg', 'Add org')
              : t('bots.connectors.addWorkspace', 'Add workspace')
            : undefined,
          onPress: openSetup
        }
      ]}
      settled={
        connected ? (
          <MobileNativeChatSettledLine
            icon={mark}
            label={t('bots.connectorOffer.connectedCapsule', '{{service}} connected', {
              service: named
            })}
            action={
              mayAddWorkspace && openSetup
                ? { label: t('bots.connectors.addWorkspace', 'Add workspace'), onPress: openSetup }
                : null
            }
            wraps={mayAddWorkspace}
            fontScale={fontScale}
          />
        ) : null
      }
      fontScale={fontScale}
    />
  )
}
