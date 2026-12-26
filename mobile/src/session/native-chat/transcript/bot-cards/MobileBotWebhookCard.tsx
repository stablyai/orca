// The ::orca-webhook card: a webhook to point a service at. Copy fetches the key-bearing link from the bot's host. Only in the hook's own
// bot's chats; anywhere else, the line that says where the URL is. Rotating stays in Settings.
import { useContext, useEffect, useRef, useState } from 'react'
import { AppState, Text, View } from 'react-native'
import { Webhook } from 'lucide-react-native'
import {
  webhookCardShows,
  webhookStatusFact,
  type WebhookStatusFact
} from '../../../../../../src/shared/bots/connectors/webhook-card-view'
import type { WebhookAdapterId } from '../../../../../../src/shared/connector-webhook-contract'
import type { NativeChatBotCardValues } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { webhookCardFallbackText } from '../../../../../../src/shared/webhook-card-fallback'
import {
  BOT_CATALOG_CHANGE_KINDS,
  BOT_CHANGE_KINDS
} from '../../../../../../src/shared/bots/core/bot-change-scope'
import { startHostBotRefresh } from '../../../../bots/core/host-bot-refresh'
import { useHostBotById } from '../../../../bots/core/host-bot-store'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { useNow } from '../../../../hooks/use-now'
import { commentRelativeTime } from '../../../../source-control/review/pull-request/comments/pr-comment-relative-time'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import {
  MobileNativeChatCard,
  mobileNativeChatSavedForLater,
  type MobileNativeChatCardProps
} from '../kit/MobileNativeChatCard'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetNote,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'
import { mobileWebhookCardSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { webhookCardRead } from './mobile-bot-card-operations'
import { copyPhoneWebhookUrl } from '../../../../bots/webhooks/mobile-webhook-url-copy'
import { typography } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

const URL_KEY_MASK = '••••••••'

type HookRead =
  | { status: 'loading' }
  | { status: 'failed' }
  | {
      status: 'ready'
      hook: {
        botId: string
        url: string
        automationName: string
        state: 'pending' | 'live' | 'paused' | 'orphaned'
        adapter: WebhookAdapterId | null
        lastCall: { at: number; signatureValid: boolean } | null
      }
    }

/** A hook's status beside its title, in words. */
export function mobileWebhookStatus(fact: WebhookStatusFact, now: number, t: Translate): string {
  switch (fact.kind) {
    case 'paused':
      return t('chat.botCards.webhook.paused', 'Paused')
    case 'orphaned':
      return t('chat.botCards.webhook.orphaned', 'Not connected')
    case 'pending':
      return t('chat.botCards.webhook.pending', 'Setting up')
    case 'noCalls':
      return t('chat.botCards.webhook.noCalls', 'No calls yet')
    case 'lastCall':
      return t('chat.botCards.webhook.lastCall', 'Last call {{ago}}', {
        ago: commentRelativeTime(new Date(fact.at).toISOString(), now, t)
      })
  }
}

export function MobileBotWebhookCard({
  directive,
  fontScale = 1
}: {
  directive: NativeChatBotCardValues['webhook']
  fontScale?: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const say = mobileWebhookCardSay(t)
  const host = useMobileBotCardHost()
  const client = host?.client ?? null
  const chatBotId = useContext(MobileNativeChatBotIdentityContext)?.botId ?? null
  const clipboard = useClipboardWriter()
  const [read, setRead] = useState<HookRead>({ status: 'loading' })
  const [copy, setCopy] = useState<MobileWebhookCopy>('idle')
  const sheet = useMobileNativeChatDetailsSheet()
  // A card that is gone copies nothing: the clipboard may hold something else by then.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const toolStyles = useThemedStyles(toolStylesSheet)
  // Until its first call it reads again on its bot's notices and back in the app, so it settles then.
  const uncalled =
    read.status === 'loading' ||
    (read.status === 'ready' &&
      read.hook.botId === chatBotId &&
      (read.hook.state === 'pending' ||
        (read.hook.state === 'live' && read.hook.lastCall === null)))
  useEffect(() => {
    if (!client || !uncalled) {
      return
    }
    let live = true
    let hookLive = false
    let asked = 0
    const readHook = (): void => {
      // Only the newest answer counts.
      const ticket = ++asked
      void webhookCardRead
        .request(client, { hookId: directive.hookId })
        .then((response) => {
          const hook = webhookCardRead.interpret(response)
          if (ticket !== asked) {
            return
          }
          hookLive = hook.state === 'live'
          if (live) {
            setRead({
              status: 'ready',
              hook: {
                ...hook,
                adapter: hook.adapter ?? null,
                lastCall: hook.lastCall ?? null
              }
            })
          }
        })
        // What was read before stays.
        .catch(
          () =>
            live &&
            ticket === asked &&
            setRead((now) => (now.status === 'ready' ? now : { status: 'failed' }))
        )
    }
    // Listed from the start: a hook that is gone isn't asked for on every tick.
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: readHook,
      listed: () => true,
      // Any notice may be the one that says it went live; after that only its bot's matter.
      interest: () =>
        hookLive
          ? { ...(chatBotId ? { botId: chatBotId } : {}), kinds: BOT_CATALOG_CHANGE_KINDS }
          : { kinds: BOT_CHANGE_KINDS }
    })
    return () => {
      live = false
      stop()
    }
  }, [client, directive.hookId, uncalled, chatBotId])
  const hook = read.status === 'ready' ? read.hook : null
  const hookBot = useHostBotById(hook?.botId ?? '')
  const shows = webhookCardShows(read.status, chatBotId, hook?.botId ?? null)
  if (shows === 'loading') {
    return (
      <MobileNativeChatStatusCard
        icon={Webhook}
        tone="neutral"
        title={say('title')}
        fontScale={fontScale}
      />
    )
  }
  if (shows === 'failed' || shows === 'elsewhere' || !hook) {
    // Only where the URL is, never the URL: the host's whole line is read out with it.
    return (
      <View
        accessible
        accessibilityLabel={webhookCardFallbackText(
          hook && hookBot ? { automationName: hook.automationName, botName: hookBot.name } : null
        )}
      >
        <MobileNativeChatStatusCard
          icon={Webhook}
          tone="neutral"
          title={
            hook
              ? t('chat.botCards.webhook.named', 'Webhook “{{name}}”', {
                  name: hook.automationName
                })
              : say('title')
          }
          meta={
            hook && hookBot
              ? t('chat.botCards.webhook.urlInSettings', 'In {{bot}}’s settings, under Webhooks', {
                  bot: hookBot.name
                })
              : t('chat.botCards.webhook.urlOnComputer', 'Copy its URL from Orca on a computer')
          }
          fontScale={fontScale}
        />
      </View>
    )
  }
  // The shown URL is masked; Copy carries the key, as on the computer.
  const copyUrl = () => {
    if (!client || copy === 'busy') {
      return
    }
    setCopy('busy')
    void copyPhoneWebhookUrl(client, directive.hookId, clipboard, () => mounted.current).then(
      (copied) => setCopy(copied.kind === 'copied' ? 'copied' : 'failed'),
      () => setCopy('failed')
    )
  }
  return (
    <>
      <MobileWebhookReadyCard
        name={hook.automationName}
        fact={webhookStatusFact(hook)}
        copy={copy}
        onCopy={copyUrl}
        onOpen={sheet.show}
        fontScale={fontScale}
        testID={`bot-webhook-card:${directive.hookId}`}
      />
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={t('chat.botCards.webhook.linkTitle', 'Webhook link')}
        subtitle={hook.automationName}
      >
        <View style={toolStyles.codeBox}>
          <Text selectable style={[toolStyles.codeText, scaledType(typography.metaSize, 1)]}>
            {`${hook.url}/${URL_KEY_MASK}`}
          </Text>
        </View>
        <MobileNativeChatSheetNote>
          {t('chat.botCards.webhook.keyHidden', 'Its key is hidden here. Copy link includes it.')}
        </MobileNativeChatSheetNote>
      </MobileNativeChatDetailsSheet>
    </>
  )
}

export type MobileWebhookCopy = 'idle' | 'busy' | 'copied' | 'failed'

/** A webhook to point a service at: a card until the service first calls, then a line. */
export function MobileWebhookReadyCard({
  name,
  fact,
  copy,
  waiting = false,
  onCopy,
  onOpen,
  problem,
  said = null,
  fontScale,
  testID
}: {
  name: string
  /** Null until the hook is read. */
  fact: WebhookStatusFact | null
  copy: MobileWebhookCopy
  /** The link isn't there to copy yet. */
  waiting?: boolean
  onCopy: () => void
  onOpen?: () => void
  problem?: MobileNativeChatCardProps['problem']
  /** What the last press did, where that isn't the link. */
  said?: string | null
  fontScale: number
  testID?: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  // "Last call 4m ago" moves on while the line is open.
  const now = useNow(60_000, fact?.kind === 'lastCall')
  const mark = (size: number, color: string) => (
    <Webhook size={size} color={color} strokeWidth={2} />
  )
  const status =
    fact === null || fact.kind === 'pending' || fact.kind === 'noCalls'
      ? null
      : mobileWebhookStatus(fact, now, t)
  // Its link can be there to copy before the service can call it.
  const settingUp = waiting || fact?.kind === 'pending'
  const copyLabel =
    copy === 'copied'
      ? t('chat.botCards.webhook.copied', 'Copied')
      : copy === 'failed'
        ? t('chat.botCards.webhook.copyFailed', 'Retry copy')
        : t('chat.card.copyLink', 'Copy link')
  return (
    <MobileNativeChatCard
      icon={mark(CHAT_CARD_ICON, colors.textPrimary)}
      title={settingUp ? name : t('chat.botCards.webhook.ready', '{{name}} is ready', { name })}
      text={
        waiting
          ? t('chat.botCards.webhook.gettingLink', 'Getting its link…')
          : fact?.kind === 'pending'
            ? mobileWebhookStatus(fact, now, t)
            : (said ??
              t(
                'chat.botCards.webhook.pasteLink',
                'Paste its link into the service that calls it.'
              ))
      }
      problem={problem}
      later={{
        label: mobileNativeChatSavedForLater(t, name),
        icon: mark(NOTIFICATION_MARK, colors.textMuted),
        // Folded, a refusal would go unseen.
        disabled: copy === 'busy'
      }}
      onOpen={onOpen}
      // Copied, the rest happens in the other service.
      quiet={copy === 'copied'}
      actions={[
        {
          label: copyLabel,
          accessibilityLabel: t('chat.card.copyLink', 'Copy link'),
          pending: copy === 'busy',
          disabled: waiting,
          onPress: onCopy
        }
      ]}
      settled={
        status ? (
          <MobileNativeChatNotificationRow
            leading={mark(NOTIFICATION_MARK, colors.textMuted)}
            title={name}
            preview={said ? `${status} · ${said}` : status}
            wraps={said !== null || Boolean(problem)}
            warning={problem?.text}
            action={{ label: copyLabel, onPress: onCopy, disabled: copy === 'busy' || waiting }}
            onPress={onOpen}
            fontScale={fontScale}
            testID={testID}
          />
        ) : null
      }
      fontScale={fontScale}
      testID={testID}
    />
  )
}
