import type { Bot } from '#shared/bot-types'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '#shared/connectors/connector-cloud-contract'
import {
  pluginConversationId,
  pluginIdPart,
  type PluginConversationKind
} from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { deliveryNote, WORDLESS_MENTION_NOTE } from '../../connector-cloud/connector-delivery-notes'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { deliverLocalMessage } from '../../external-conversations/local-connector-admission'
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import {
  localConnectorContextItem,
  LocalConnectorAdmission
} from '../../local-connectors/admission'
import {
  discardLocalReplies,
  type DiscardableReplyJournal
} from '../../local-connectors/disconnect-replies'
import { isTooOldToAnswer } from '../../local-connectors/message-age'
import { RecentMessages } from '../../local-connectors/recent-messages'
import { quotedAuthorAccess, type SenderRole } from '../../local-connectors/sender-role'
import type { ChatAppStateStore } from './chat-app-state-store'

/** Chats that start at the same time; each may have to start an agent. */
const MOST_AT_ONCE = 8
const QUOTE_MAX_CHARS = 8_000
const PLACE_MAX_CHARS = 256

/** The account a message came in on. */
export type ChatAppInboxAccount = {
  /** Its id in the bot's record. */
  id: string
  /** Another one after each new connect by the owner, unlike `id`. */
  binding: string
  botId: string
  appName: string
  me: string
}

export type ChatAppInboxDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  journal: () => DiscardableReplyJournal | null
  now?: () => number
}

type Heard = Pick<ChatIncoming, 'id' | 'sender' | 'text'>

/** What becomes of a message in a plugin's chat app: who may ask, which chat it goes to, and what of
 *  it is kept. Resolving tells the chat app that Orca has it. */
export class ChatAppInbox {
  private readonly admission: LocalConnectorAdmission
  private readonly recent = new Map<string, RecentMessages<Heard>>()
  private readonly starts = new PrioritySemaphore(MOST_AT_ONCE)

  constructor(private readonly deps: ChatAppInboxDeps) {
    this.admission = new LocalConnectorAdmission('plugin', { now: deps.now })
  }

  async received(account: ChatAppInboxAccount, message: ChatIncoming): Promise<void> {
    const { state, now = Date.now } = this.deps
    const { chat, sender, thread, addressed, replyTo } = message
    const bot = this.deps.bot(account.botId)
    const seam = this.deps.seam()
    if (!bot || !seam) {
      throw new Error('Orca cannot take messages right now')
    }
    await state.ready()
    if (state.wasTaken(account.id, chat.id, message.id)) {
      // The write that made it safe may have failed the first time.
      return state.saved()
    }
    const isGroup = state.isGroup(account.id, chat)
    const text = message.text.trim()
    const mentioned = isGroup && addressed === 'me'
    const author = { id: sender.id, name: sender.name, fromBot: sender.bot }
    if (
      this.admission.isIgnoredSender(author, {
        botSenderId: account.me,
        namedInGroup: mentioned
      }) ||
      (message.sentAt !== undefined && isTooOldToAnswer(message.sentAt, isGroup, now()))
    ) {
      return
    }
    state.met(account.id, sender)
    const inChain = isGroup && thread === undefined
    const chain = inChain && replyTo && state.chainOf(account.id, chat.id, replyTo.id)
    const [kind, id]: [PluginConversationKind, string | undefined] = !isGroup
      ? ['direct', thread]
      : inChain
        ? ['reply', message.id]
        : ['thread', thread]
    const externalId =
      chain || pluginConversationId({ account: account.id, chat: chat.id, kind, id })
    const key = { source: 'plugin' as const, externalId }
    const ongoing = isGroup && seam.linkedChat(key, bot.id) !== null
    const decision = await this.admission.evaluateThread(bot, null, {
      accountId: account.id,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: chat.id,
        ...(isGroup ? { externalId } : {}),
        ...(ongoing ? { threadId: externalId } : {})
      },
      author,
      text,
      hasContent: Boolean(text || mentioned || replyTo?.text),
      mentioned,
      addressedToOther: addressed === 'others',
      botSenderId: account.me,
      conversationId: `${chat.id}\0${thread ?? ''}`
    })
    const place = `${chat.id}\0${thread ?? ''}`
    if (decision.kind !== 'admit') {
      if (decision.kind === 'notice') {
        // Nobody can be told yet.
        decision.releaseNotice()
      }
      if (isGroup && !bot.paused && !sender.bot) {
        this.hear(account.id, place, message)
      }
      state.take(account.id, chat.id, message.id, chain || null, now())
      return
    }
    // A chain that goes on has said it all before; whatever else is in the group is not about it.
    const earlier = isGroup && !(ongoing && inChain) ? this.heard(account.id, place) : []
    await this.deliver(
      seam,
      key,
      [chat.id, message.id].map(pluginIdPart).join('/'),
      this.startInput({ account, bot, message, text, isGroup, earlier, role: decision.role }, key)
    )
    if (isGroup && inChain) {
      this.hear(account.id, place, message)
    } else {
      this.recent.get(account.id)?.places.delete(place)
    }
    state.take(account.id, chat.id, message.id, inChain ? externalId : null, now())
    await state.saved()
  }

  async people(account: string): Promise<ChatIncoming['sender'][]> {
    await this.deps.state.ready()
    return this.deps.state.people(account)
  }

  /** The account is gone. */
  async forget(account: string): Promise<void> {
    const { state, journal } = this.deps
    await state.ready()
    state.forget(account)
    this.recent.delete(account)
    this.admission.clearAccount(account)
    await discardLocalReplies(journal, `plugin:${account}`)
    await state.saved()
  }

  close(): void {
    this.deps.state.close()
  }

  /** Resolves once the chat has saved the message; from there on a restart does not lose it. */
  private async deliver(
    seam: ExternalConversationSeam,
    key: { source: 'plugin'; externalId: string },
    message: string,
    input: ConnectorStartInput
  ): Promise<void> {
    const { receipts } = seam
    const done = await this.starts.acquire(0)
    try {
      for (let attempt = 1; ; attempt += 1) {
        const id = attempt === 1 ? message : `${message}/${attempt}`
        const before = receipts.known(key, id)
        const result = before
          ? await receipts.recorded(key, id)
          : await deliverLocalMessage(seam, this.deps.host(), key, id, input)
        if (
          result?.outcome === 'accepted' ||
          // Told in the chat: the agent could not start, or a person stopped it.
          (result?.outcome === 'refused' &&
            (result.failure || result.reason === 'conversation_cancelled')) ||
          (await this.isInChat(key.externalId, id))
        ) {
          return
        }
        if (!before) {
          throw new Error(`the message was not saved: ${result?.reason}`)
        }
        // Orca quit before the chat had it, and a delivery that began never runs again.
      }
    } finally {
      done()
    }
  }

  private async isInChat(externalId: string, deliveryId: string): Promise<boolean> {
    await this.deps.host().chat?.ensure()
    const journal = this.deps.journal()
    const account = localReplyAccount({ source: 'plugin', externalId })
    if (!journal || !account) {
      throw new Error('Orca cannot look into its chats right now')
    }
    return (await journal.read(undefined, { keys: [{ account, deliveryId }] })).length > 0
  }

  private startInput(
    asked: {
      account: ChatAppInboxAccount
      bot: Bot
      message: ChatIncoming
      text: string
      isGroup: boolean
      earlier: Heard[]
      role: SenderRole
    },
    key: { source: 'plugin'; externalId: string }
  ): ConnectorStartInput {
    const { account, bot, message, text, isGroup, earlier, role } = asked
    const { chat, sender, replyTo } = message
    const access = (author: ChatIncoming['sender'] | undefined) =>
      author?.id === account.me
        ? {}
        : quotedAuthorAccess(bot, 'plugin', account.id, null, chat.id, {
            id: author?.id,
            fromBot: author?.bot ?? false
          })
    const quote = replyTo?.text?.trim()
    const context: ConnectorContextItem[] = earlier
      .filter(({ id }) => !quote || id !== replyTo?.id)
      .map((heard) =>
        localConnectorContextItem(
          { userId: heard.sender.id, name: heard.sender.name, text: heard.text },
          access(heard.sender).noAccess ? null : 'member'
        )
      )
    if (quote) {
      const { name } = replyTo?.sender ?? {}
      context.push({
        kind: 'quoted',
        ...(name ? { name } : {}),
        ...access(replyTo?.sender),
        text: sliceAtCodeUnitLimit(quote, QUOTE_MAX_CHARS)
      })
    }
    const asker: ConnectorAsker = {
      userId: sender.id,
      ...(sender.name ? { name: sender.name } : {}),
      role,
      ...(sender.bot ? { app: true as const } : {}),
      appName: account.appName,
      place: {
        kind: isGroup ? 'group_message' : 'direct_message',
        id: sliceAtCodeUnitLimit(chat.name || chat.id, PLACE_MAX_CHARS)
      },
      text,
      context
    }
    const mentioned = isGroup && message.addressed === 'me'
    const note =
      !text && context.length > 0
        ? { note: WORDLESS_MENTION_NOTE }
        : deliveryNote({ mentioned, ...(text ? {} : { bareMention: true }), asker }, [], null)
    return {
      agent: bot.agent,
      target: { kind: 'bot', botId: bot.id },
      prompt: text,
      asker: { ...asker, ...note },
      reply: { account: localReplyAccount(key)!, bindingId: account.binding }
    }
  }

  private heard(account: string, place: string): Heard[] {
    return this.recent.get(account)?.places.get(place) ?? []
  }

  private hear(account: string, place: string, { id, sender, text }: ChatIncoming): void {
    if (text.trim()) {
      const recent = this.recent.get(account) ?? new RecentMessages<Heard>()
      this.recent.set(account, recent)
      recent.push(place, recent.places.get(place) ?? [], { id, sender, text: text.trim() })
    }
  }
}
