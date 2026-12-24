// The ::orca-webhook card: a webhook to point a service at. Copy fetches the key-bearing link from the bot's host. Only in the hook's own
// bot's chats; anywhere else, the line that says where the URL is. Rotating stays in Settings.
import { useContext, useEffect, useState } from 'react'
import { View } from 'react-native'
import { Webhook } from 'lucide-react-native'
import {
  webhookCardShows,
  webhookStatusFact,
  type WebhookStatusFact
} from '../../../../../../src/shared/bots/webhook-card-view'
import type { WebhookAdapterId } from '../../../../../../src/shared/connector-webhook-contract'
import type { NativeChatBotCardValues } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { webhookCardFallbackText } from '../../../../../../src/shared/webhook-card-fallback'
import { useHostBotById } from '../../../../bots/host-bot-store'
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
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'
import { mobileWebhookCardSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { webhookCardRead } from './mobile-bot-card-operations'
import { copyPhoneWebhookUrl } from '../../../../bots/webhooks/mobile-webhook-url-copy'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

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
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void webhookCardRead
      .request(client, { hookId: directive.hookId })
      .then((response) => {
        const hook = webhookCardRead.interpret(response)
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
      .catch(() => live && setRead({ status: 'failed' }))
    return () => {
      live = false
    }
  }, [client, directive.hookId])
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
    if (!client) {
      return
    }
    setCopy('busy')
    void copyPhoneWebhookUrl(client, directive.hookId, clipboard).then(
      (copied) => setCopy(copied.kind === 'copied' ? 'copied' : 'failed'),
      () => setCopy('failed')
    )
  }
  return (
    <MobileWebhookReadyCard
      name={hook.automationName}
      fact={webhookStatusFact(hook)}
      copy={copy}
      onCopy={copyUrl}
      fontScale={fontScale}
      testID={`bot-webhook-card:${directive.hookId}`}
    />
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
  const copyLabel =
    copy === 'copied'
      ? t('chat.botCards.webhook.copied', 'Copied')
      : copy === 'failed'
        ? t('chat.botCards.webhook.copyFailed', 'Retry copy')
        : t('chat.card.copyLink', 'Copy link')
  return (
    <MobileNativeChatCard
      icon={mark(CHAT_CARD_ICON, colors.textPrimary)}
      title={waiting ? name : t('chat.botCards.webhook.ready', '{{name}} is ready', { name })}
      text={
        waiting
          ? t('chat.botCards.webhook.gettingLink', 'Getting its link…')
          : t('chat.botCards.webhook.pasteLink', 'Paste its link into the service that calls it.')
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
            preview={status}
            warning={typeof problem?.text === 'string' ? problem.text : null}
            action={{ label: copyLabel, onPress: onCopy }}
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
