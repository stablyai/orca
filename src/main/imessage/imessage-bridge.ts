import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { canonicalPeer } from '#shared/imessage-address'
import type { Bot } from '#shared/bot-types'
import { connectorRefusalSentence } from '#shared/connectors/connector-failure-copy'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { LocalConnectorAdmission } from '../local-connectors/admission'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { sendIMessageFiles } from './imessage-bridge-files'
import { isAsyncQuestionPrompt } from '../external-conversations/external-conversation-chat-prompts'
import { imessagePlainText } from './imessage-plain-text'
import { clipIMessage, IMessagePromptSlot } from './imessage-prompt'
import { IMESSAGE_CHOICE, isIMessageStop } from './imessage-inbound-controls'
import {
  drainLocalReplies,
  isLocalDirectDeliveryId,
  LOCAL_POST_DELIVERY_PREFIX,
  localReplyText,
  sentOutboxPost
} from '../external-conversations/local-connector-replies'
import { noteConnectorPost } from '../external-conversations/connector-post-note'
import type { Binding, Transport } from './imessage-transport'
import type { SelfRow } from './chat-db-reader'

type Seam = Pick<
  ExternalConversationSeam,
  'start' | 'send' | 'linkedChat' | 'answer' | 'watch' | 'replyTarget' | 'cancel' | 'signal'
> &
  Partial<Pick<ExternalConversationSeam, 'promptShown'>>
export type BridgeDeps = {
  bot: () => Pick<Bot, 'id' | 'name' | 'agent' | 'paused' | 'members'> | undefined
  turnsAway?: (botId: string) => boolean
  host: () => ExternalConversationHost
  seam: Seam
  journal: () => ConnectorReplyJournal | null
  call: Transport
  now: () => number
}

export function createIMessageBridge(binding: Binding, deps: BridgeDeps) {
  const { generation, botId, dedicated } = binding
  const owner = canonicalPeer(binding.owner)
  const { seam, call, now } = deps
  const account = `imessage:${generation}`
  const key = { source: 'imessage' as const, externalId: account }
  let after: string | null = null
  let active = true
  const prompts = new IMessagePromptSlot()
  const admission = new LocalConnectorAdmission('imessage', { ownerOnly: true, now })
  const bound = () => {
    const bot = deps.bot()
    return active && !seam.signal.aborted && bot?.id === botId ? bot : undefined
  }
  const current = () => {
    const bot = bound()
    return bot?.paused ? undefined : bot
  }
  const signature = () => (dedicated ? '' : `[${bound()?.name ?? 'Scout'}]`)
  const same = (c: { source: string; externalId: string }) =>
    c.source === key.source && c.externalId === key.externalId
  const watch: ConversationWatchListener = (event) => {
    if (!active) {
      return
    }
    const item =
      event.kind === 'snapshot' ? event.conversations.find((c) => same(c.conversation)) : event
    if (!item || !same(item.conversation)) {
      return
    }
    if ('kind' in item && item.kind === 'unlinked') {
      prompts.clear()
      return
    }
    if ('kind' in item && item.kind === 'turn-ended') {
      prompts.turnEnded()
      void drain().catch(() => undefined)
      return
    }
    if (!('prompt' in item)) {
      return
    }
    if (!item.prompt) {
      prompts.clear()
    } else if (('answered' in item && item.answered) || ('closed' in item && item.closed)) {
      prompts.settle(item.prompt.promptId)
    } else {
      prompts.activate(item.prompt)
    }
  }
  // A local bridge: it routes prompts by who raised them (asLocalBridge).
  const release = seam.watch({ ...deps.host(), localBridge: true }, watch)
  const post = async (request: string | undefined, id: string, body: string) => {
    if (!current() || !seam.linkedChat(key, botId)) {
      return
    }
    return reply(request, id, body)
  }
  const reply = async (request: string | undefined, id: string, body: string) => {
    const clean = body.replace(/(?!\t|\r|\n)\p{Cc}/gu, '')
    const text = clean.trim() ? clipIMessage(dedicated ? clean : `${signature()} ${clean}`) : ''
    return (await call({ kind: 'reply', generation, reply: { request, id, text } })).outcome
  }
  async function cancelStoppedTurn(
    host: ExternalConversationHost,
    id: string
  ): Promise<'done' | 'retry'> {
    const chat = seam.linkedChat(key, botId)
    if (!chat) {
      return 'done'
    }
    const paneKey = chatPaneKey(chat.sessionId)
    const turnId = seam.replyTarget(paneKey)?.turnId ?? null
    const { stopMatches } = await call({
      kind: 'bindStop',
      generation,
      key: id,
      sessionId: chat.sessionId,
      turnId
    })
    if (stopMatches === undefined || !bound()) {
      return 'retry'
    }
    // The desktop may have started another turn while the worker recorded this Stop.
    if (
      !stopMatches ||
      seam.linkedChat(key, botId)?.sessionId !== chat.sessionId ||
      (seam.replyTarget(paneKey)?.turnId ?? null) !== turnId
    ) {
      return 'done'
    }
    const result = await seam.cancel(host, key, id, turnId)
    return result.outcome === 'refused' && result.reason !== 'turn_not_running' ? 'retry' : 'done'
  }
  async function deliver(
    row: SelfRow,
    blocked: boolean
  ): Promise<'stop-poll' | 'hold-messages' | 'cleared' | void> {
    if (deps.turnsAway?.(botId)) {
      return 'stop-poll'
    }
    const bot = bound()
    if (!bot) {
      return
    }
    const sender = canonicalPeer(row.sender)
    if (!sender || (dedicated && row.fromMe)) {
      return
    }
    const decision = admission.evaluate(bot, owner, {
      accountId: generation,
      place: { kind: 'dm', chatId: account },
      author: { id: sender },
      text: row.text
    })
    if (decision.kind === 'ignore' && decision.noticeKind !== 'bot_paused') {
      return
    }
    const host = deps.host()
    const text = row.text
    const control = IMESSAGE_CHOICE.exec(text)
    const pending = prompts.current
    const open =
      pending &&
      (isAsyncQuestionPrompt(pending.prompt) ? pending.expires > 0 : pending.expires > now()) &&
      row.created >= pending.expires - 300_000
        ? pending
        : null
    const asker = {
      userId: generation,
      role: 'owner' as const,
      text,
      place: { kind: 'direct_message' as const, id: account },
      context: []
    }
    const replyStamp = { account }
    const ownerStop =
      isIMessageStop(text) &&
      (decision.kind === 'admit' ||
        ('noticeKind' in decision && decision.noticeKind === 'bot_paused'))
    if (ownerStop) {
      if (decision.kind === 'notice') {
        decision.releaseNotice()
      }
      if ((await cancelStoppedTurn(host, row.key)) === 'retry') {
        return 'stop-poll'
      }
    } else if (decision.kind === 'notice') {
      // Dropped even when the notice fails; a notice held back by the send limit retries next message.
      const sent = await reply(row.key, `paused:${row.key}`, decision.text).catch((e: unknown) =>
        console.warn('[imessage] paused notice failed', e)
      )
      if (sent === 'deferred') {
        decision.releaseNotice()
      }
    } else if (decision.kind !== 'admit') {
      // Rate-limited paused message: still acknowledged below so resume never replays it.
    } else if (control) {
      if (open && open.code === control[2].toUpperCase()) {
        const result = await seam.answer(
          host,
          key,
          open.prompt.promptId,
          open.prompt.options[Number(control[1]) - 1].id,
          { deliveryId: row.key, asker, reply: replyStamp }
        )
        if (result.outcome === 'refused') {
          return 'stop-poll'
        }
        if (result.outcome === 'accepted') {
          prompts.settle(open.prompt.promptId)
        }
      }
    } else if (!open || !/^\s*>?\s*[12](?:\s+[a-z0-9]{4,8})?\s*$/i.test(text)) {
      // Prompt answers can unblock the chat, but ordinary requests must stay in order.
      if (blocked) {
        return 'hold-messages'
      }
      const result = await deliverLocalMessage(seam, host, key, row.key, {
        agent: bot.agent,
        target: { kind: 'bot', botId },
        prompt: text,
        asker,
        reply: replyStamp
      })
      if (result.outcome !== 'accepted') {
        console.warn('[imessage] admission failed', result.outcome, result.reason)
        const sentence =
          result.outcome === 'refused' && connectorRefusalSentence(result, process.platform)
        const told =
          sentence &&
          (await reply(row.key, `refused:${row.key}`, sentence).catch((e: unknown) =>
            console.warn('[imessage] refusal notice failed', e)
          ))
        // Once told, the person sends again: a later try here would answer twice.
        if (told !== 'submitted' && told !== 'already-attempted') {
          return result.reason === 'agent_not_reachable' ||
            result.reason === 'disk_full' ||
            result.reason === 'delivery_backlog_full'
            ? 'hold-messages'
            : undefined
        }
      }
    }
    if (active) {
      if (ownerStop) {
        await call({ kind: 'ackThroughStop', generation, key: row.key })
        return 'cleared'
      }
      await call({ kind: 'ack', generation, keys: [row.key] })
    }
  }
  let draining: Promise<void> | null = null
  let drainAgain = false
  function drain(): Promise<void> {
    if (draining) {
      drainAgain = true
      return draining
    }
    draining = (async () => {
      try {
        do {
          drainAgain = false
          await drainOnce()
        } while (drainAgain && active)
      } finally {
        draining = null
        drainAgain = false
      }
    })()
    return draining
  }
  async function drainOnce() {
    const journal = deps.journal()
    if (!current() || !journal) {
      return
    }
    const chat = seam.linkedChat(key, botId)
    const p = prompts.current
    if (p && !p.expires && chat) {
      const owed = (await journal.read(chat.sessionId)).find(
        (row) => row.account === account && same(row.conversation) && !row.fill
      )
      if (owed && prompts.current === p) {
        const at = now()
        const outcome = await post(owed.deliveryId, `prompt:${p.prompt.promptId}`, p.text)
        if (outcome === 'submitted') {
          prompts.submitted(p, at + 300_000)
          if (prompts.current === p) {
            seam.promptShown?.(key, p.prompt.promptId)
          }
        } else if (outcome === 'already-attempted' && prompts.current === p) {
          prompts.settle(p.prompt.promptId)
        }
      }
    }
    const page = await journal.readOwed(account, after, 50)
    after = page.length === 50 ? page[49].deliveryId : null
    await drainLocalReplies(journal, account, key.source, page, async (row) => {
      if (!current() || !same(row.conversation)) {
        return false
      }
      const markdown = localReplyText(row.fill, current()?.name)
      if (markdown === null) {
        return true
      }
      const text = imessagePlainText(markdown)
      const id = row.fill.answerDeliveryId
      const isPost = id.startsWith(LOCAL_POST_DELIVERY_PREFIX)
      const request = isLocalDirectDeliveryId(id) ? undefined : id
      const result = isPost
        ? await reply(undefined, `answer:${id}`, text)
        : await post(request, `answer:${id}`, text)
      const sent = result === 'submitted' && sentOutboxPost(row, botId, text)
      if (sent) {
        await noteConnectorPost(key, sent)
      }
      // 'unknown-request' is permanent (pruned request); 'not-ready' is transient (Messages signed out / -600).
      return (
        result === 'submitted' || result === 'already-attempted' || result === 'unknown-request'
      )
    })
  }
  function stop() {
    active = false
    prompts.clear()
    release()
  }
  const canSend = (id: string) =>
    Boolean(current() && id === account && seam.linkedChat(key, botId))
  return {
    stop,
    drain,
    sendFiles: (id: string, replyId: string, files: readonly OutboundFileItem[]) =>
      sendIMessageFiles({ generation, canSend: () => canSend(id), drain, call }, replyId, files),
    async disconnect() {
      stop()
      await call({ kind: 'disconnect', generation })
    },
    async poll() {
      if (!bound()) {
        return
      }
      const { rows } = await call({ kind: 'scan', generation, signature: signature() })
      if (!rows) {
        return
      }
      let blocked = false
      for (const row of rows) {
        const result = await deliver(row, blocked)
        if (result === 'stop-poll') {
          break
        }
        if (result) {
          blocked = result === 'hold-messages'
        }
      }
      await drain()
    }
  }
}
