// Shared desktop connector admission: authorization, paused/not-allowed cooldowns, teammate buffer, and mention/thread rules.
import type { Bot } from '../../shared/bot-types'
import type { LocalChatAppSource } from '#shared/connectors/chat-app-registry'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { botPausedSentence } from '../../shared/connectors/connector-failure-copy'
import { threadMuteSaving } from '../connector-cloud/connector-thread-mute-saves'
import { LocalBotAsks } from './bot-asks'
import { localGroupAllowed, localSenderRole, refusedText, type SenderRole } from './sender-role'

export type LocalConnectorSource = LocalChatAppSource
export type AdmissionNoticeKind = 'not_allowed' | 'bot_paused'
export type ChatBot = Pick<Bot, 'name' | 'paused' | 'members'>
export type ChatPlace = {
  readonly kind: 'dm' | 'group'
  readonly chatId: string
  readonly threadId?: string
  readonly externalId?: string
}
export type OwnerPlaceTarget = {
  readonly source: LocalConnectorSource
  readonly externalId: string
  readonly label: string
  /** Epoch ms when the owner was last seen on this connector; 0 when unknown. */
  readonly lastUsedAt: number
}
export type ChatAuthor = { readonly id: string; readonly name?: string; readonly fromBot?: boolean }
export type InboundMessage = {
  readonly accountId: string
  readonly place: ChatPlace
  readonly author: ChatAuthor
  readonly text: string | null
  readonly hasContent?: boolean
  readonly mentioned?: boolean
  /** Woken by a configured per-group main-chat regex rule (human group top-level only; never a real @mention). */
  readonly regexTriggered?: boolean
  readonly addressedToOther?: boolean
  readonly bufferTeammate?: boolean
  readonly botSenderId?: string | null
  /** What requests from bots are capped in: one conversation, from its first message, or a group. */
  readonly conversationId?: string
  /** The person our own assistant wrote it for: it asks as them, with no more rights than theirs. */
  readonly writtenFor?: string
  /** It was looked at before and its turn has come: a request from a bot is counted already, and a
   *  leave may stand behind it, so it must not wait for one. */
  readonly again?: true
}

export const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
export const MAX_TEAMMATE_CONTEXT_LINES = 20

export type LocalConnectorContextLine = { userId: string; name?: string; text: string }

export type LocalThreadMute = {
  readonly isMuted: (externalId: string) => boolean
  readonly unmute: (externalId: string) => Promise<void>
}
const installedThreadMutes = new Map<LocalConnectorSource, LocalThreadMute>()
export const installLocalThreadMute = (s: LocalConnectorSource, m: LocalThreadMute | null): void =>
  void (m ? installedThreadMutes.set(s, m) : installedThreadMutes.delete(s))

export type AdmissionDecision =
  | { kind: 'ignore'; noticeKind?: AdmissionNoticeKind; muted?: true }
  | { kind: 'no_content'; role: SenderRole }
  | { kind: 'notice'; noticeKind: AdmissionNoticeKind; text: string; releaseNotice: () => void }
  | {
      kind: 'admit'
      role: SenderRole
      reopenedLeftThread?: true
      /** Empties the buffer: called once the message is sure to carry the lines. */
      takeTeammateContext: () => LocalConnectorContextLine[]
      restoreTeammateContext: () => void
    }

const IGNORED: AdmissionDecision = { kind: 'ignore' }
const MUTED_IGNORED: AdmissionDecision = { kind: 'ignore', muted: true }

export const localConnectorContextItem = (
  line: LocalConnectorContextLine,
  role: SenderRole | null
): Extract<ConnectorContextItem, { kind: 'earlier' | 'no_access' }> => ({
  kind: role ? 'earlier' : 'no_access',
  userId: line.userId,
  ...(line.name ? { name: line.name } : {}),
  text: line.text
})

export const localTurnAwayNotice = (
  bot: Pick<Bot, 'name' | 'paused'>,
  role: SenderRole | null
): string | null =>
  bot.paused
    ? role && botPausedSentence(bot.name, role === 'owner')
    : refusedText(`ask ${bot.name}`)

function deletePrefixed(map: Map<string, unknown>, prefix: string): void {
  for (const key of map.keys()) {
    if (key.startsWith(prefix)) {
      map.delete(key)
    }
  }
}

export class LocalConnectorAdmission {
  private readonly botAsks = new LocalBotAsks()
  private readonly noticeSentAt = new Map<string, number>()
  private readonly teammateLines = new Map<string, LocalConnectorContextLine[]>()

  constructor(
    readonly source: LocalConnectorSource,
    private readonly options: { ownerOnly?: boolean; now?: () => number } = {}
  ) {}

  async evaluateThread(
    bot: ChatBot,
    ownerId: string | null | undefined,
    msg: InboundMessage,
    now = (this.options.now ?? Date.now)()
  ): Promise<AdmissionDecision> {
    const extId = msg.place.externalId ?? msg.place.threadId
    await (extId &&
      !msg.again &&
      threadMuteSaving({ source: this.source, externalId: extId })?.catch(() => undefined))
    const decision = this.evaluate(bot, ownerId, msg, now)
    if (decision.kind === 'admit' && decision.reopenedLeftThread && extId) {
      await installedThreadMutes.get(this.source)?.unmute(extId)
    }
    return decision
  }

  /** Whether a message goes no further: our own, or another bot's that doesn't name this one in a group. */
  isIgnoredSender(
    author: Pick<ChatAuthor, 'id' | 'fromBot'>,
    msg: { botSenderId?: string | null; namedInGroup: boolean }
  ): boolean {
    return (
      !author.id || author.id === msg.botSenderId || Boolean(author.fromBot && !msg.namedInGroup)
    )
  }

  clearAccount(accountId: string): void {
    const prefix = `${accountId}:`
    this.botAsks.clear(prefix)
    deletePrefixed(this.noticeSentAt, prefix)
    deletePrefixed(this.teammateLines, prefix)
  }

  evaluate(
    bot: ChatBot,
    ownerId: string | null | undefined,
    msg: InboundMessage,
    now = (this.options.now ?? Date.now)()
  ): AdmissionDecision {
    const { accountId, place, author, botSenderId } = msg
    const mentioned = msg.mentioned ?? false
    const isGroup = place.kind === 'group'
    const inBoundThread = isGroup && Boolean(place.threadId)
    const regexTriggered = Boolean(
      msg.regexTriggered && isGroup && !inBoundThread && !author.fromBot
    )
    if (
      !author.id ||
      (botSenderId && author.id === botSenderId) ||
      (isGroup && !inBoundThread && !mentioned && !regexTriggered)
    ) {
      return IGNORED
    }
    const muteId = place.externalId ?? place.threadId
    const threadLeft =
      isGroup && Boolean(muteId && installedThreadMutes.get(this.source)?.isMuted(muteId))
    // Only a person brings the bot back into a thread it left.
    if (threadLeft && (!mentioned || author.fromBot)) {
      return MUTED_IGNORED
    }
    const reopening = (decision: AdmissionDecision): AdmissionDecision =>
      threadLeft && decision.kind === 'admit' ? { ...decision, reopenedLeftThread: true } : decision
    if (author.fromBot) {
      return this.evaluateBot(bot, ownerId, msg, now)
    }
    const rawRole =
      localSenderRole(bot, this.source, accountId, ownerId, author.id) ??
      (isGroup &&
      (mentioned || regexTriggered) &&
      localGroupAllowed(bot, this.source, accountId, place.chatId)
        ? 'member'
        : null)
    const role = this.options.ownerOnly && rawRole !== 'owner' ? null : rawRole
    if (!role) {
      return this.evaluateUnauthorized(bot, msg, isGroup, inBoundThread, mentioned, now)
    }
    if (inBoundThread && !mentioned && msg.addressedToOther) {
      return IGNORED
    }
    if (bot.paused) {
      return regexTriggered && !mentioned
        ? IGNORED
        : this.takeNotice(bot, msg, 'bot_paused', role, now)
    }
    if (msg.hasContent === false) {
      return { kind: 'no_content', role }
    }
    this.botAsks.personAsked(msg)
    return reopening(this.admit(accountId, place.threadId, role))
  }

  private evaluateUnauthorized(
    bot: ChatBot,
    msg: InboundMessage,
    isGroup: boolean,
    inBoundThread: boolean,
    mentioned: boolean,
    now: number
  ): AdmissionDecision {
    if (bot.paused) {
      return IGNORED
    }
    if (inBoundThread && !mentioned) {
      if (msg.bufferTeammate && msg.text) {
        const ctxKey = `${msg.accountId}:${msg.place.threadId}`
        const list = this.teammateLines.get(ctxKey) ?? []
        const { id: userId, name } = msg.author
        list.push({ userId, ...(name ? { name } : {}), text: msg.text })
        if (list.length > MAX_TEAMMATE_CONTEXT_LINES) {
          list.shift()
        }
        this.teammateLines.set(ctxKey, list)
      }
      return IGNORED
    }
    // Never post a refusal reply to an unmentioned group message (e.g. regex match by an uninvited user).
    if ((isGroup && !mentioned) || this.options.ownerOnly) {
      return IGNORED
    }
    return this.takeNotice(bot, msg, 'not_allowed', null, now)
  }

  // Another bot asks as itself, as on Slack: only in a group, by naming this bot, and only when it is
  // on Who can ask. Never the owner; a refusal says nothing, since an answer could start a loop.
  private evaluateBot(
    bot: ChatBot,
    ownerId: string | null | undefined,
    msg: InboundMessage,
    now: number
  ): AdmissionDecision {
    const { accountId, author, place, writtenFor } = msg
    const asker = writtenFor ?? author.id
    const role =
      localSenderRole(bot, this.source, accountId, writtenFor ? ownerId : null, asker) ??
      (writtenFor && localGroupAllowed(bot, this.source, accountId, place.chatId) ? 'member' : null)
    if (
      this.options.ownerOnly ||
      place.kind !== 'group' ||
      !msg.mentioned ||
      msg.hasContent === false ||
      bot.paused ||
      author.id === ownerId ||
      !role
    ) {
      return IGNORED
    }
    if (!msg.again && !this.botAsks.take(msg, now)) {
      return IGNORED
    }
    return this.admit(accountId, place.threadId, role)
  }

  private takeNotice(
    bot: ChatBot,
    msg: InboundMessage,
    noticeKind: AdmissionNoticeKind,
    role: SenderRole | null,
    now: number
  ): AdmissionDecision {
    const text = localTurnAwayNotice(bot, role)
    if (!text) {
      return IGNORED
    }
    const key = `${msg.accountId}:${msg.place.chatId}:${msg.author.id}:${noticeKind}`
    // Ordering invariant: prune, check, and stamp cooldown synchronously before any await.
    for (const [entryKey, sentAt] of this.noticeSentAt) {
      if (now - sentAt >= NOTICE_COOLDOWN_MS) {
        this.noticeSentAt.delete(entryKey)
      }
    }
    if ((this.noticeSentAt.get(key) ?? -Infinity) + NOTICE_COOLDOWN_MS > now) {
      return { kind: 'ignore', noticeKind }
    }
    this.noticeSentAt.set(key, now)
    return {
      kind: 'notice',
      noticeKind,
      text,
      releaseNotice: () => {
        if (this.noticeSentAt.get(key) === now) {
          this.noticeSentAt.delete(key)
        }
      }
    }
  }

  private admit(
    accountId: string,
    threadId: string | undefined,
    role: SenderRole
  ): Extract<AdmissionDecision, { kind: 'admit' }> {
    const key = `${accountId}:${threadId}`
    let taken: LocalConnectorContextLine[] = []
    let restored = false
    return {
      kind: 'admit',
      role,
      takeTeammateContext: () => {
        taken = this.teammateLines.get(key) ?? []
        this.teammateLines.delete(key)
        return taken
      },
      restoreTeammateContext: () => {
        if (restored || taken.length === 0) {
          return
        }
        restored = true
        const next = [...taken, ...(this.teammateLines.get(key) ?? [])].slice(
          -MAX_TEAMMATE_CONTEXT_LINES
        )
        this.teammateLines.set(key, next)
      }
    }
  }
}
