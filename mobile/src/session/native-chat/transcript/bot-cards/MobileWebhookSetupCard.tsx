// A webhook automation's setup card in its chat, as on the computer: Copy URL up front, the key and a
// sample call one tap away. Drawn in place of the saved row, so the URL is never folded away.
import { useContext, useEffect, useRef, useState } from 'react'
import { AppState, Text, View } from 'react-native'
import { Check, ChevronDown, ChevronRight, Webhook } from 'lucide-react-native'
import {
  webhookAdapterName,
  webhookStatusFact
} from '../../../../../../src/shared/bots/webhook-card-view'
import type { AgentJournalAutomationSavedHost } from '../../../../../../src/shared/agent-journal-orca-card-items'
import type { WebhookAdapterId } from '../../../../../../src/shared/connector-webhook-contract'
import { webhookSample, WEBHOOK_WRITE } from '../../../../bots/webhooks/mobile-webhook-operations'
import {
  webhookErrorMessage,
  webhookReplyErrorCode,
  type WebhookErrorCode
} from '../../../../bots/webhooks/mobile-webhook-copy'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { randomV4Uuid } from '../../../../platform/random-v4-uuid'
import { copyPhoneWebhookUrl } from '../../../../bots/webhooks/mobile-webhook-url-copy'
import { startHostBotRefresh } from '../../../../bots/host-bot-refresh'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticePill } from '../notices/MobileNativeChatNoticePill'
import { webhookCardRead } from './mobile-bot-card-operations'
import { useMobileWebhookTarget } from './use-mobile-webhook-target'
import { MobileBotCardActions, MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'
import { mobileWebhookStatus } from './MobileBotWebhookCard'
import { MobileGoogleSetupReceipt } from './MobileGoogleSetupCardParts'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

const MASK = '••••••••'

type Hook = {
  state: 'pending' | 'live' | 'paused' | 'orphaned'
  adapter: WebhookAdapterId | null
  lastCall: { at: number; signatureValid: boolean } | null
}

// Hooks whose URL was copied here this session, so the receipt survives the row scrolling away.
const copiedHooks = new Set<string>()

export function MobileWebhookSetupCard({
  hookId,
  name,
  host,
  fontScale
}: {
  hookId: string
  /** The automation's name. */
  name: string
  /** Target paired host when created remotely via `--environment <remote>`. */
  host?: AgentJournalAutomationSavedHost
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const chatBotName = useContext(MobileNativeChatBotIdentityContext)?.name ?? ''
  const target = useMobileWebhookTarget(host, chatBotName)
  const { client, botName } = target
  const clipboard = useClipboardWriter()
  const [hook, setHook] = useState<Hook | null>(null)
  const [copied, setCopied] = useState(() => copiedHooks.has(hookId))
  const [busy, setBusy] = useState(false)
  // The last action's outcome, said under the card: a refusal, or that a sample went out.
  const [note, setNote] = useState<{ text: string; failed: boolean; hostUpdate?: true } | null>(
    null
  )
  const [open, setOpen] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const called = hook?.state === 'live' && hook.lastCall !== null
  // "Last call 4m ago" moves on only once there is a call.
  const now = useNow(60_000, called)
  // Raised when the host or hook changes and on unmount: an answer for an older scope copies nothing.
  const keyScope = useRef(0)
  useEffect(() => {
    keyScope.current += 1
    return () => {
      keyScope.current += 1
    }
  }, [client, hookId])
  // Until the hook is live it reads again on the host's notices, so Copy URL turns on by itself.
  const waiting = hook === null || hook.state === 'pending'
  useEffect(() => {
    if (!client || !waiting) {
      return
    }
    let live = true
    let replied = false
    const read = (): void => {
      void webhookCardRead
        .request(client, { hookId })
        .then((reply) => webhookCardRead.interpret(reply))
        .then(
          (answer) => {
            replied = true
            if (live) {
              setReadFailed(false)
              setHook({
                state: answer.state,
                adapter: answer.adapter ?? null,
                lastCall: answer.lastCall ?? null
              })
            }
          },
          // A failed read leaves Copy URL on, whose tap says why; the refresh keeps trying meanwhile.
          () => {
            if (live) {
              setReadFailed(true)
            }
          }
        )
    }
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: read,
      listed: () => replied
    })
    return () => {
      live = false
      stop()
    }
  }, [client, hookId, waiting])

  // A computer too old for webhooks is named by the update line, read only when one refuses.
  const refusalNote = (code: WebhookErrorCode) =>
    code === 'host_needs_update'
      ? { text: '', failed: true, hostUpdate: true as const }
      : { text: webhookErrorMessage(code, botName, t, ''), failed: true }
  // Copy or send, one at a time; a refusal or a sent sample is said under the card.
  const settle = (work: Promise<{ text: string; failed: boolean } | null>): void => {
    setBusy(true)
    setNote(null)
    void work
      .then(setNote, (caught: unknown) => {
        const message = caught instanceof Error ? caught.message : String(caught)
        const disconnected =
          client?.getState() !== 'connected' ||
          /\b(not connected|disconnected|offline|unreachable)\b/i.test(message)
        setNote(refusalNote(disconnected ? 'host_offline' : 'failed'))
      })
      .finally(() => setBusy(false))
  }
  const copy = (what: 'url' | 'key'): void => {
    if (!client) {
      if (target.offline) {
        setNote(refusalNote('host_offline'))
      }
      return
    }
    const scope = keyScope.current
    settle(
      copyPhoneWebhookUrl(client, hookId, clipboard, () => scope === keyScope.current, what).then(
        (result) => {
          if (result.kind === 'refused') {
            return refusalNote(result.code)
          }
          if (result.kind === 'dropped') {
            return null
          }
          if (what === 'key') {
            return { text: t('bots.webhooks.copiedKey', 'Key copied'), failed: false }
          }
          copiedHooks.add(hookId)
          setCopied(true)
          return null
        }
      )
    )
  }
  const sendSample = (): void => {
    if (!client) {
      return
    }
    settle(
      webhookSample
        .request(client, { hookId, operationId: randomV4Uuid() }, WEBHOOK_WRITE)
        .then((reply) =>
          reply.ok
            ? { text: t('bots.webhooks.sample.sent', 'Sample call sent'), failed: false }
            : refusalNote(webhookReplyErrorCode(reply.error.code, reply.error.message))
        )
    )
  }

  const pending = target.offline
    ? false
    : target.loading || (hook === null ? !readFailed : hook.state === 'pending')
  const status = called
    ? { label: t('chat.botCards.webhookSetup.on', 'On'), on: true }
    : hook && hook.state !== 'live'
      ? { label: mobileWebhookStatus(webhookStatusFact(hook), now, t), on: false }
      : null
  const meta = scaledType(typography.metaSize, fontScale, 4)
  return (
    <View style={styles.wrap}>
      <MobileBotCardFrame
        avatar={<Webhook size={14} color={colors.textMuted} />}
        heading={t('chat.botCards.webhookSetup.heading', 'Set up a webhook')}
        trailing={
          status ? (
            <Text style={[status.on ? styles.on : styles.muted, meta]}>{`· ${status.label}`}</Text>
          ) : null
        }
        title={name}
        meta={
          <MobileBotCardMeta fontScale={fontScale}>
            {called && hook
              ? mobileWebhookStatus(webhookStatusFact(hook), now, t)
              : t('chat.botCards.webhookSetup.hint', 'Point your service at this URL')}
          </MobileBotCardMeta>
        }
        fontScale={fontScale}
        testID={`webhook-setup-card:${hookId}`}
      >
        <MobileBotCardActions>
          <MobileNativeChatNoticePill
            label={
              pending
                ? t('chat.botCards.webhookSetup.gettingUrl', 'Getting the URL…')
                : copied
                  ? t('chat.botCards.webhook.copied', 'Copied')
                  : t('chat.botCards.webhook.copyUrl', 'Copy URL')
            }
            Icon={copied && !pending ? Check : undefined}
            primary={!called}
            disabled={pending || busy || (!client && !target.offline)}
            onPress={() => copy('url')}
          />
          {pending || !hook ? null : (
            <MobileNativeChatNoticePill
              label={t('chat.botCards.webhookSetup.keyAndSecret', 'Key and signing secret')}
              TrailingIcon={open ? ChevronDown : ChevronRight}
              onPress={() => setOpen((value) => !value)}
            />
          )}
        </MobileBotCardActions>
        {open && hook ? (
          <View>
            <Field
              label={t('chat.botCards.webhookSetup.headerKey', 'Header key')}
              value={`Bearer ${MASK}`}
              action={t('chat.botCards.webhookSetup.copy', 'Copy')}
              onPress={busy ? undefined : () => copy('key')}
              fontScale={fontScale}
            />
            <Field
              label={t('chat.botCards.webhookSetup.signingSecret', 'Signing secret')}
              value={
                hook.adapter
                  ? webhookAdapterName(hook.adapter)
                  : t('chat.botCards.webhookSetup.noSecret', 'None')
              }
              fontScale={fontScale}
            />
            <Field
              label={t('chat.botCards.webhookSetup.sampleCall', 'Sample call')}
              value={t('chat.botCards.webhookSetup.sampleNote', 'Starts a real run')}
              action={t('chat.botCards.webhookSetup.send', 'Send')}
              onPress={busy || hook.state !== 'live' ? undefined : sendSample}
              fontScale={fontScale}
            />
          </View>
        ) : null}
        {note ? (
          <Text style={[note.failed ? styles.error : styles.muted, meta]}>
            {note.hostUpdate ? <WebhookHostUpdateLine /> : note.text}
          </Text>
        ) : null}
      </MobileBotCardFrame>
      {copied ? (
        <MobileGoogleSetupReceipt
          text={t('chat.botCards.webhookSetup.copiedReceipt', '✓ URL copied')}
          fontScale={fontScale}
        />
      ) : null}
    </View>
  )
}

function Field({
  label,
  value,
  action,
  onPress,
  fontScale
}: {
  label: string
  value: string
  action?: string
  onPress?: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const meta = scaledType(typography.metaSize, fontScale, 4)
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, meta]}>{label}</Text>
      <Text style={[styles.fieldValue, meta]}>{value}</Text>
      {action ? (
        <Text
          accessibilityRole="button"
          accessibilityState={onPress ? undefined : { disabled: true }}
          suppressHighlighting
          onPress={onPress}
          style={[styles.fieldAction, !onPress && styles.disabled, meta]}
        >
          {action}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  wrap: { gap: spacing.xs },
  on: { color: colors.statusGreen },
  muted: { color: colors.textMuted },
  error: { color: colors.statusRed },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 36,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  fieldLabel: { width: 100, color: colors.textMuted },
  fieldValue: { flex: 1, color: colors.textPrimary },
  fieldAction: { color: colors.textPrimary, fontWeight: '600' },
  disabled: { opacity: 0.4 }
}))

function WebhookHostUpdateLine() {
  return useHostUpdateToast().message
}
