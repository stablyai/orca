// A webhook automation's setup card in its chat: its link to copy, the key and a sample call a tap away. Drawn in place of the saved row, so the URL is never folded away.
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  webhookAdapterName,
  webhookStatusFact
} from '../../../../../../src/shared/bots/connectors/webhook-card-view'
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
} from '../../../../../../src/shared/bots/core/bot-change-scope'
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

/** A copy and a sample can be waiting at once, so each keeps its own outcome. */
type CardNotes = { copy: CardNote | null; sample: CardNote | null; last: 'copy' | 'sample' }

const NO_NOTES: CardNotes = { copy: null, sample: null, last: 'copy' }

// The one line under the card: a failure stays in view, else what was answered last.
function shownNote({ copy, sample, last }: CardNotes): CardNote | null {
  if (copy?.failed || sample?.failed) {
    return copy?.failed ? copy : sample
  }
  return last === 'copy' ? (copy ?? sample) : (sample ?? copy)
}

// Unanswered sample calls, kept once for every card of a hook: none can start a second run, and
// each says the outcome. The promise never rejects.
const sendingSamples = new Map<string, Promise<CardNote>>()
const sampleListeners = new Set<() => void>()

function subscribeToSamples(listener: () => void): () => void {
  sampleListeners.add(listener)
  return () => sampleListeners.delete(listener)
}

function trackSample(hookId: string, call: Promise<CardNote>): void {
  const sending = call.finally(() => {
    sendingSamples.delete(hookId)
    sampleListeners.forEach((listener) => listener())
  })
  sendingSamples.set(hookId, sending)
  sampleListeners.forEach((listener) => listener())
}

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
  // A copy is under way. A sample is followed apart from it: it holds Send only.
  const [busy, setBusy] = useState(false)
  // What the host said under the card: a refusal, or that a sample went out.
  const [notes, setNotes] = useState(NO_NOTES)
  const note = shownNote(notes)
  const say = (from: CardNotes['last'], outcome: CardNote | null): void =>
    setNotes((previous) => ({ ...previous, [from]: outcome, last: from }))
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
  // One copy at a time; a refusal or a sent sample is said under the card.
  const running = useRef(false)
  const settle = (work: () => Promise<CardNote | null>): void => {
    running.current = true
    setBusy(true)
    setNotes(NO_NOTES)
    void work()
      .then(
        (outcome) => say('copy', outcome),
        () => say('copy', { text: webhookErrorMessage('failed', botName, t, ''), failed: true })
      )
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  const sending = useSyncExternalStore(subscribeToSamples, () => sendingSamples.get(hookId))
  const shownHook = useRef(hookId)
  shownHook.current = hookId
  // The effect holds the promise of its render, so an answer before it runs is still said.
  useEffect(() => {
    if (!sending) {
      return
    }
    say('sample', null)
    void sending.then((outcome) => {
      if (shownHook.current === hookId) {
        say('sample', outcome)
      }
    })
  }, [hookId, sending])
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
    if (!client || running.current || sendingSamples.has(hookId)) {
      return
    }
    setNotes(NO_NOTES)
    trackSample(
      hookId,
      webhookSample
        // The request times out on its own, so the hook is always released.
        .request(client, { hookId, operationId: randomV4Uuid() }, WEBHOOK_WRITE)
        .then((reply) =>
          reply.ok
            ? { text: t('bots.webhooks.sample.sent', 'Sample call sent'), failed: false }
            : refusalNote(webhookReplyErrorCode(reply.error.code))
        )
        .catch(() => ({ text: webhookErrorMessage('failed', botName, t, ''), failed: true }))
    )
  }

  const pending = hook === null ? !readFailed : hook.state === 'pending'
  const headerKeyLabel = t('chat.botCards.webhookSetup.headerKey', 'Header key')
  const copyLabel = t('chat.botCards.webhookSetup.copy', 'Copy')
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
              title={headerKeyLabel}
              subtitle={MASKED_KEY}
              value={copyLabel}
              accessibilityLabel={`${headerKeyLabel}, ${copyLabel}`}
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
              disabled={busy || sending !== undefined || hook?.state !== 'live'}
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
