import { canonicalPeer } from '../../shared/imessage-address'
import { randomBytes } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { LocalConnectorAdmission } from '../local-connectors/admission'
import { LOCAL_CHAT_ADAPTERS } from '../local-connectors/chat-adapter'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { sendIMessageFiles } from './imessage-bridge-files'
import {
  drainLocalReplies,
  isLocalDirectDeliveryId,
  LOCAL_POST_DELIVERY_PREFIX,
  localReplyText
} from '../external-conversations/local-connector-replies'
import type { Binding, Transport } from './imessage-transport'
import type { SelfRow } from './chat-db-reader'

type Seam = Pick<
  ExternalConversationSeam,
  'start' | 'send' | 'linkedChat' | 'answer' | 'watch' | 'cancel' | 'signal'
>
export type BridgeDeps = {
  bot: () => Pick<Bot, 'id' | 'name' | 'agent' | 'paused' | 'members'> | undefined
  host: () => ExternalConversationHost
  seam: Seam
  journal: () => ConnectorReplyJournal | null
  call: Transport
  now: () => number
  wait?: (ms: number) => Promise<void>
}

function clip(text: string): string {
  if (Buffer.byteLength(text) <= 4096) {
    return text
  }
  return `${Buffer.from(text)
    .subarray(0, 4050)
    .toString()
    .replace(/\uFFFD$/u, '')}… Open Orca for the rest.`
}

function choice(prompt: ConnectorPrompt) {
  if (
    prompt.raisedBy !== 'conversation' ||
    prompt.kind === 'unsupported' ||
    prompt.options.length !== 2
  ) {
    return null
  }
  const code = randomBytes(3).toString('hex').toUpperCase()
  const question =
    prompt.kind === 'approval' ? prompt.summary || `Approve ${prompt.tool}?` : prompt.question
  const text = `${question}\nReply 1 ${code} for ${prompt.options[0].label} or 2 ${code} for ${prompt.options[1].label}.`
  if (Buffer.byteLength(text) > 3500) {
    return null
  }
  return { code, text, prompt, expires: 0 }
}

function isStop(text: string) {
  return /^stop$/i.test(text.trim())
}

export function createIMessageBridge(binding: Binding, deps: BridgeDeps) {
  const { generation, botId, dedicated } = binding
  const owner = canonicalPeer(binding.owner)
  const { seam, call, now } = deps
  const account = `imessage:${generation}`
  const key = { source: 'imessage' as const, externalId: account }
  let after: string | null = null
  let active = true
  let pending: ReturnType<typeof choice> = null
  const admission = new LocalConnectorAdmission(LOCAL_CHAT_ADAPTERS.imessage, now)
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
    if ('kind' in item && (item.kind === 'unlinked' || item.kind === 'turn-ended')) {
      pending = null
      if (item.kind === 'turn-ended') {
        void drain().catch(() => undefined)
      }
    }
    if (!('prompt' in item)) {
      return
    }
    if (!item.prompt || ('answered' in item && item.answered)) {
      pending = null
    } else if (pending?.prompt.promptId !== item.prompt.promptId) {
      pending = choice(item.prompt)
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
    const text = clean.trim() ? clip(dedicated ? clean : `${signature()} ${clean}`) : ''
    return (await call({ kind: 'reply', generation, reply: { request, id, text } })).outcome
  }
  async function deliver(row: SelfRow, blocked: string[]): Promise<'retry' | void> {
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
    const control = /^([12]) ([A-F0-9]{6})$/i.exec(text)
    const open =
      pending && pending.expires > now() && row.created >= pending.expires - 300_000
        ? pending
        : null
    if (decision.kind === 'notice') {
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
          open.prompt.options[Number(control[1]) - 1].id
        )
        if (result.outcome === 'refused') {
          return 'retry'
        }
        if (pending === open) {
          pending = null
        }
      }
    } else if (isStop(text)) {
      if (seam.linkedChat(key, botId)) {
        await seam.cancel(host, key, row.key)
      }
    } else if (!open || !/^\s*>?\s*[12](?:\s+[a-z0-9]{4,8})?\s*$/i.test(text)) {
      const asker = {
        userId: generation,
        role: 'owner' as const,
        text,
        place: { kind: 'direct_message' as const, id: account },
        context: []
      }
      const reply = { account }
      const result = await deliverLocalMessage(seam, host, key, row.key, {
        agent: bot.agent,
        target: { kind: 'bot', botId },
        prompt: text,
        asker,
        reply
      })
      if (result.outcome !== 'accepted') {
        console.warn('[imessage] admission failed', result.outcome, result.reason)
        return
      }
    }
    if (active) {
      await call({ kind: 'ack', generation, keys: [...blocked, row.key] })
      blocked.length = 0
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
    const p = pending
    if (p && !p.expires && chat) {
      const owed = (await journal.read(chat.sessionId)).find(
        (row) => row.account === account && same(row.conversation) && !row.fill
      )
      if (owed && pending === p) {
        const at = now()
        const outcome = await post(owed.deliveryId, `prompt:${p.prompt.promptId}`, p.text)
        if (outcome === 'submitted') {
          p.expires = at + 300_000
        } else if (outcome === 'already-attempted' && pending === p) {
          pending = null
        }
      }
    }
    const page = await journal.readOwed(account, after, 50)
    after = page.length === 50 ? page[49].deliveryId : null
    await drainLocalReplies(journal, account, key.source, page, async (row) => {
      if (!current() || !same(row.conversation)) {
        return false
      }
      const text = localReplyText(row.fill, current()?.name)
      if (text === null) {
        return true
      }
      const id = row.fill.answerDeliveryId
      const isPost = id.startsWith(LOCAL_POST_DELIVERY_PREFIX)
      const request = isLocalDirectDeliveryId(id) ? undefined : id
      const result = isPost
        ? await reply(undefined, `answer:${id}`, text)
        : await post(request, `answer:${id}`, text)
      // 'unknown-request' is permanent (pruned request); 'not-ready' is transient (Messages signed out / -600).
      return (
        result === 'submitted' || result === 'already-attempted' || result === 'unknown-request'
      )
    })
  }
  function stop() {
    active = false
    pending = null
    release()
  }
  const canSend = (id: string) =>
    Boolean(current() && id === account && seam.linkedChat(key, botId))
  return {
    stop,
    drain,
    sendFiles: (id: string, replyId: string, files: readonly OutboundFileItem[]) =>
      sendIMessageFiles(
        { generation, canSend: () => canSend(id), drain, call, wait: deps.wait },
        replyId,
        files
      ),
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
      const blocked: string[] = []
      for (const row of rows) {
        // Stop acknowledges the blocked prefix together with the cancellation.
        if ((blocked.length && !isStop(row.text)) || (await deliver(row, blocked)) === 'retry') {
          blocked.push(row.key)
        }
      }
      await drain()
    }
  }
}
