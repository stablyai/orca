// A webhook automation's setup card in its chat: its link to copy, the key and a sample call a tap away. Drawn in place of the saved row, so the URL is never folded away.
import { useContext, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  webhookAdapterName,
  webhookStatusFact
} from '../../../../../../src/shared/bots/webhook-card-view'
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
import {
  BOT_CATALOG_CHANGE_KINDS,
  BOT_CHANGE_KINDS
} from '../../../../../../src/shared/bots/bot-change-scope'
import { startHostBotRefresh } from '../../../../bots/core/host-bot-refresh'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { webhookCardRead } from './mobile-bot-card-operations'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  MobileNativeChatSheetNote,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { MobileWebhookReadyCard } from './MobileBotWebhookCard'

const MASKED_KEY = 'Bearer ••••••••'

type Hook = {
  state: 'pending' | 'live' | 'paused' | 'orphaned'
  adapter: WebhookAdapterId | null
  lastCall: { at: number; signatureValid: boolean } | null
}

// Hooks whose URL was copied here this session, so Copied survives the row scrolling away.
const copiedHooks = new Set<string>()

type CardNote = { text: string; failed: boolean; hostUpdate?: true }

// Sample calls still unanswered, so a card that replaces the sender can't start a second run.
const sendingSamples = new Map<string, Promise<CardNote>>()

export function MobileWebhookSetupCard({
  hookId,
  name,
  fontScale
}: {
  hookId: string
  /** The automation's name. */
  name: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const client = useMobileBotCardHost()?.client ?? null
  const identity = useContext(MobileNativeChatBotIdentityContext)
  const botName = identity?.name ?? ''
  const botId = identity?.botId ?? null
  const clipboard = useClipboardWriter()
  const [hook, setHook] = useState<Hook | null>(null)
  const [copied, setCopied] = useState(() => copiedHooks.has(hookId))
  const [busy, setBusy] = useState(() => sendingSamples.has(hookId))
  // The last action's outcome, said under the card: a refusal, or that a sample went out.
  const [note, setNote] = useState<CardNote | null>(null)
  // Only a refused link asks for its copy again; the key and the sample say so in the sheet.
  const [linkFailed, setLinkFailed] = useState(false)
  const sheet = useMobileNativeChatDetailsSheet()
  const [readFailed, setReadFailed] = useState(false)
  // Raised when the host or hook changes and on unmount: an answer for an older scope copies nothing.
  const keyScope = useRef(0)
  useEffect(() => {
    keyScope.current += 1
    return () => {
      keyScope.current += 1
    }
  }, [client, hookId])
  // Until its first call it reads again on the host's notices, so the link turns on, then the card
  // settles, by itself.
  const waiting =
    hook === null || hook.state === 'pending' || (hook.state === 'live' && hook.lastCall === null)
  useEffect(() => {
    if (!client || !waiting) {
      return
    }
    let current = true
    let live = false
    let replied = false
    let asked = 0
    const read = (): void => {
      // Only the newest answer counts.
      const ticket = ++asked
      void webhookCardRead
        .request(client, { hookId })
        .then((reply) => webhookCardRead.interpret(reply))
        .then(
          (answer) => {
            replied = true
            if (ticket !== asked) {
              return
            }
            live = answer.state === 'live'
            if (current) {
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
            if (current && ticket === asked) {
              setReadFailed(true)
            }
          }
        )
    }
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: read,
      listed: () => replied,
      // Any notice may be the one that says it went live; after that only its bot's matter.
      interest: () =>
        live
          ? { ...(botId ? { botId } : {}), kinds: BOT_CATALOG_CHANGE_KINDS }
          : { kinds: BOT_CHANGE_KINDS }
    })
    return () => {
      current = false
      stop()
    }
  }, [client, hookId, waiting, botId])

  // A computer too old for webhooks is named by the update line, read only when one refuses.
  const refusalNote = (code: WebhookErrorCode) =>
    code === 'host_needs_update'
      ? { text: '', failed: true, hostUpdate: true as const }
      : { text: webhookErrorMessage(code, botName, t, ''), failed: true }
  // Copy or send, one at a time; a refusal or a sent sample is said under the card.
  const running = useRef(false)
  const settle = (work: () => Promise<CardNote | null>): void => {
    running.current = true
    setBusy(true)
    setNote(null)
    void work()
      .then(setNote, () =>
        setNote({
          text: webhookErrorMessage('failed', botName, t, ''),
          failed: true
        })
      )
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  // A card mounted while its hook's sample is still being sent waits for that answer. The call
  // seen at the first render is kept: it can be answered, and forgotten, before the effect runs.
  const [atMount] = useState(() => ({ hookId, sending: sendingSamples.get(hookId) }))
  useEffect(() => {
    const sending =
      sendingSamples.get(hookId) ?? (atMount.hookId === hookId ? atMount.sending : undefined)
    if (sending) {
      settle(() => sending)
    }
  }, [hookId, atMount])
  const copy = (what: 'url' | 'key'): void => {
    if (!client || running.current) {
      return
    }
    const scope = keyScope.current
    setLinkFailed(what === 'url')
    settle(() =>
      copyPhoneWebhookUrl(client, hookId, clipboard, () => scope === keyScope.current, what).then(
        (result) => {
          if (result.kind === 'refused') {
            return refusalNote(result.code)
          }
          setLinkFailed(false)
          if (result.kind === 'dropped') {
            return null
          }
          if (what === 'key') {
            // The clipboard holds the key now, not the link.
            copiedHooks.delete(hookId)
            setCopied(false)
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
    if (!client || running.current) {
      return
    }
    settle(() => {
      // Another card of this hook is sending: wait for its answer, not a second run.
      const already = sendingSamples.get(hookId)
      if (already) {
        return already
      }
      const sending = webhookSample
        .request(client, { hookId, operationId: randomV4Uuid() }, WEBHOOK_WRITE)
        .then((reply) =>
          reply.ok
            ? { text: t('bots.webhooks.sample.sent', 'Sample call sent'), failed: false }
            : refusalNote(webhookReplyErrorCode(reply.error.code))
        )
        // The request times out on its own, so this always runs.
        .finally(() => sendingSamples.delete(hookId))
      sendingSamples.set(hookId, sending)
      return sending
    })
  }

  const pending = hook === null ? !readFailed : hook.state === 'pending'
  return (
    <>
      <MobileWebhookReadyCard
        name={name}
        fact={hook ? webhookStatusFact(hook) : null}
        copy={busy && !sheet.open ? 'busy' : linkFailed ? 'failed' : copied ? 'copied' : 'idle'}
        waiting={pending || !client}
        onCopy={() => copy('url')}
        onOpen={hook && !pending ? sheet.show : undefined}
        problem={
          note?.failed && !sheet.open
            ? { tone: 'red', text: note.hostUpdate ? <WebhookHostUpdateLine /> : note.text }
            : null
        }
        // A sample starts a real run, so the card says it went out even with the sheet closed.
        said={note && !note.failed && !sheet.open ? note.text : null}
        fontScale={fontScale}
        testID={`webhook-setup-card:${hookId}`}
      />
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={t('chat.botCards.webhookSetup.keysShort', 'Key and secret')}
        subtitle={name}
      >
        <MobileNativeChatSheetGroups>
          <ListGroup>
            <ListRow
              title={t('chat.botCards.webhookSetup.headerKey', 'Header key')}
              subtitle={MASKED_KEY}
              value={t('chat.botCards.webhookSetup.copy', 'Copy')}
              disabled={busy}
              onPress={() => copy('key')}
            />
            <ListRow
              title={t('chat.botCards.webhookSetup.signingSecret', 'Signing secret')}
              value={
                hook?.adapter
                  ? webhookAdapterName(hook.adapter)
                  : t('chat.botCards.webhookSetup.notSet', 'None')
              }
            />
            <ListRow
              title={t('chat.botCards.webhookSetup.sampleCall', 'Sample call')}
              subtitle={t('chat.botCards.webhookSetup.startsRealRun', 'Starts a real run')}
              value={t('chat.botCards.webhookSetup.send', 'Send')}
              disabled={busy || hook?.state !== 'live'}
              onPress={sendSample}
            />
          </ListGroup>
          {note ? (
            <MobileNativeChatSheetNote>
              {note.hostUpdate ? <WebhookHostUpdateLine /> : note.text}
            </MobileNativeChatSheetNote>
          ) : null}
        </MobileNativeChatSheetGroups>
      </MobileNativeChatDetailsSheet>
    </>
  )
}

function WebhookHostUpdateLine() {
  return useHostUpdateToast().message
}
