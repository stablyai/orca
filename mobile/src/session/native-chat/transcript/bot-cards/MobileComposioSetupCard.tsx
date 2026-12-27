// A Composio setup card in a bot's chat, as the desktop's ComposioSetupChatCard: drawn from the host's
// Composio state (the key and the bot's sign-ins), so it moves on as things change on any device.
// Composio's own pages are ordinary web pages, so the phone opens them in the browser.
import { useContext, useState } from 'react'
import { View } from 'react-native'
import { KeyRound, Plug, Unplug } from 'lucide-react-native'
import { COMPOSIO_PAGES } from '../../../../../../src/shared/composio/composio-apps'
import type { ComposioSetupCardRef } from '../../../../../../src/shared/composio/composio-setup-card'
import { useHostBotById } from '../../../../bots/core/host-bot-store'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import { MobileNativeChatCardField } from '../kit/MobileNativeChatCardField'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'
import { MobileBotCardFallback } from './MobileBotCardFallback'
import { MobileBotCardSendContext, useMobileBotCardHost } from './mobile-bot-card-host'
import { composioDeclineKey, composioSetKey } from './mobile-composio-operations'
import { rereadMobileComposio, useMobileComposio } from './mobile-composio-store'
import { useComposioCall, type MobileComposioScope } from './MobileComposioCardParts'
import { MobileComposioConnectCard } from './MobileComposioConnectCard'
import { MobileComposioEventsCard } from './MobileComposioEventsCard'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

function KeyCard({
  scope,
  hostLabel
}: {
  scope: MobileComposioScope
  hostLabel: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { client, hostKey, card, sessionId, view, fontScale } = scope
  const [changing, setChanging] = useState(false)
  const [key, setKey] = useState('')
  const { busy, error, run } = useComposioCall()
  const added = view.status?.key === 'ok'
  const rejected = view.status?.key === 'rejected'
  const trimmed = key.trim()
  const save = () =>
    void run(async () => {
      // A setup card's key moves its bot's chat on; Change key only replaces it.
      const from = added ? {} : { botId: card.botId, app: card.app, sessionId }
      composioSetKey.interpret(await composioSetKey.request(client, { key: trimmed, ...from }))
      setKey('')
      setChanging(false)
      rereadMobileComposio(hostKey, card.botId)
    })
  const decline = () =>
    void run(async () => {
      composioDeclineKey.interpret(
        await composioDeclineKey.request(client, { botId: card.botId, sessionId })
      )
    })
  const replaces = added || rejected
  const host = hostLabel || t('chat.botCards.composio.yourComputer', 'your computer')
  return (
    <MobileNativeChatCard
      icon={<KeyRound size={CHAT_CARD_ICON} color={colors.textPrimary} strokeWidth={2} />}
      title={
        replaces
          ? t('chat.botCards.composio.keyRejectedTitle', 'Replace your Composio key')
          : t('chat.botCards.composio.keyTitle', 'Add your Composio key')
      }
      // One key for every bot there, whichever asked for it.
      text={t('chat.botCards.composio.keyForAll', 'For all your bots. Stays on {{host}}.', {
        host
      })}
      problem={
        error
          ? { tone: 'red', text: error, keepText: true }
          : rejected
            ? {
                tone: 'red',
                text: t('chat.botCards.composio.keyStopped', 'The old key stopped working'),
                keepText: true
              }
            : null
      }
      later={{
        label: mobileNativeChatSavedForLater(t, 'Composio'),
        disabled: busy,
        // Closing a key you came back to change leaves the old one.
        ...(changing ? { folds: false, onClose: () => setChanging(false) } : { onClose: decline })
      }}
      // The key goes in the line above; this is where to get one.
      quiet
      actions={[
        {
          label: t('chat.botCards.composio.getKey', 'Get a key'),
          onPress: () => openExternalLink(COMPOSIO_PAGES.apiKeys)
        }
      ]}
      settled={
        added && !changing ? (
          <MobileNativeChatSettledLine
            label={t('chat.botCards.composio.capsule.keyAdded', 'Composio key added')}
            onPress={() => {
              setKey('')
              setChanging(true)
            }}
            accessibilityLabel={t(
              'chat.botCards.composio.capsule.keyAddedChange',
              'Composio key added, Change'
            )}
            fontScale={fontScale}
          />
        ) : null
      }
      fontScale={fontScale}
    >
      <MobileNativeChatCardField
        label={t('chat.botCards.composio.keyLabel', 'Composio API key')}
        placeholder={t('chat.botCards.composio.keyPlaceholder', 'Paste your key')}
        value={key}
        onChangeText={setKey}
        secret
        action={{
          label: replaces
            ? t('chat.botCards.composio.replaceShort', 'Replace')
            : t('bots.tools.addButton', 'Add'),
          accessibilityLabel: replaces
            ? t('chat.botCards.composio.replaceKey', 'Replace key')
            : t('chat.botCards.composio.addKey', 'Add key'),
          pending: busy,
          onPress: save
        }}
        fontScale={fontScale}
      />
    </MobileNativeChatCard>
  )
}

function ReadyCard({ scope }: { scope: MobileComposioScope }): React.JSX.Element | null {
  const t = useMobileTranslation()
  const { card, view, botName, fontScale } = scope
  const panel = useBotPanelOpener(card.botId)
  const app = card.app
  if (!app) {
    return null
  }
  const signIns = view.connections?.connections.filter((entry) => entry.app === app.slug) ?? []
  const connection = signIns.find((entry) => entry.status === 'active')
  // The card was true when written; the key, the bot's tool or the sign-in may be gone since.
  const gone =
    view.status !== null &&
    (view.status.key !== 'ok' || !view.status.added || (signIns.length > 0 && !connection))
  const pending = view.connections?.pending.some((entry) => entry.app === app.slug)
  const label = t('chat.botCards.composio.readyTitle', '{{bot}} can now use {{app}}', {
    bot: botName,
    app: app.name
  })
  const account = connection?.label?.trim() || null
  const custody = account
    ? t('chat.botCards.composio.readyAs', 'As {{label}}. Your app sign-ins are held by Composio.', {
        label: account
      })
    : t('chat.botCards.composio.custody', 'Your app sign-ins are held by Composio.')
  const browseOnComputer = t(
    'chat.botCards.composio.browseOnComputer',
    'Browse more apps from the bot’s Tools in Orca on your computer.'
  )
  // The desktop's Browse more apps opens the bot's app catalog: the phone's is in Add a connector.
  const line = gone ? (
    <MobileNativeChatStatusCard
      icon={Unplug}
      tone="amber"
      title={t('chat.botCards.composio.goneTitle', '{{bot}} can’t use {{app}} now', {
        bot: botName,
        app: app.name
      })}
      meta={t('chat.botCards.composio.goneDetail', 'Set it up again from the bot’s Tools.')}
      fontScale={fontScale}
    />
  ) : panel ? (
    <MobileNativeChatSettledLine
      label={label}
      detail={account}
      action={{
        label: t('chat.botCards.composio.browse', 'Browse more apps'),
        onPress: () => panel.open({ settings: { kind: 'add' } })
      }}
      wraps
      accessibilityLabel={`${label}. ${custody}`}
      fontScale={fontScale}
    />
  ) : (
    <MobileNativeChatSettledLine
      label={label}
      detail={[account, browseOnComputer].filter(Boolean).join(' · ')}
      wraps
      accessibilityLabel={`${label}. ${custody} ${browseOnComputer}`}
      fontScale={fontScale}
    />
  )
  return (
    <View style={{ gap: spacing.xs }}>
      {line}
      {pending || (connection && !gone) ? <MobileComposioConnectCard scope={scope} again /> : null}
    </View>
  )
}

export function MobileComposioSetupCard({
  card,
  fallback,
  fontScale
}: {
  card: ComposioSetupCardRef
  fallback: string
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const sessionId = useContext(MobileBotCardSendContext)?.sessionId ?? undefined
  const bot = useHostBotById(card.botId)
  const view = useMobileComposio(host?.client ?? null, host?.hostKey ?? null, card.botId)
  if (!host?.client || !bot) {
    return (
      <MobileBotCardFallback
        icon={Plug}
        title={t('chat.botCards.composio.fallbackTitle', 'Composio setup')}
        meta={t('chat.botCards.finishOnComputer', 'Finish it in Orca on your computer')}
        fallback={fallback}
        fontScale={fontScale}
      />
    )
  }
  const scope: MobileComposioScope = {
    client: host.client,
    hostKey: host.hostKey,
    card,
    sessionId,
    botName: bot.name,
    view,
    fontScale
  }
  switch (card.card) {
    case 'key':
      return <KeyCard scope={scope} hostLabel={host.hostLabel} />
    case 'connect':
      return <MobileComposioConnectCard scope={scope} />
    case 'ready':
      return <ReadyCard scope={scope} />
    case 'events':
      return <MobileComposioEventsCard scope={scope} />
  }
}
