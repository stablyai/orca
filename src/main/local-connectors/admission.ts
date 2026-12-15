// Shared desktop connector admission: authorization, paused/not-allowed cooldowns, teammate buffer, mention/thread rule, and bot relay cap.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { botPausedSentence } from '../../shared/connectors/connector-failure-copy'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'
import type {
  AdmissionNoticeKind,
  ChatAdapter,
  ChatAuthor,
  ChatBot,
  InboundMessage,
  SenderRole
} from './chat-adapter'

export const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
export const MAX_TEAMMATE_CONTEXT_LINES = 20
export const MAX_BOT_RELAYS = 6

export type LocalConnectorContextLine = { userId: string; name?: string; text: string }
export type AdmissionIgnoreReason = 'ignored' | 'relay_cap' | 'teammate_buffered' | 'cooldown'

export type AdmissionDecision =
  | { kind: 'ignore'; reason: AdmissionIgnoreReason; noticeKind?: AdmissionNoticeKind }
  | { kind: 'no_content'; role: SenderRole }
  | { kind: 'notice'; noticeKind: AdmissionNoticeKind; text: string; releaseNotice: () => void }
  | {
      kind: 'admit'
      role: SenderRole
      teammateContext: LocalConnectorContextLine[]
      restoreTeammateContext: () => void
    }

const IGNORED: AdmissionDecision = { kind: 'ignore', reason: 'ignored' }

export const localConnectorContextItem = (
  line: LocalConnectorContextLine,
  role: SenderRole | null
): Extract<ConnectorContextItem, { kind: 'earlier' | 'no_access' }> => ({
  kind: role ? 'earlier' : 'no_access',
  userId: line.userId,
  ...(line.name ? { name: line.name } : {}),
  text: line.text
})

export function localSenderRole(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): SenderRole | null {
  if (owner && owner === sender) {
    return 'owner'
  }
  return bot.members.some(
    (m) => botMemberSource(m) === source && m.id === sender && m.workspaceId === workspaceId
  )
    ? 'member'
    : null
}

// Matches Slack/Discord (owner-controls.ts): owner or invited Who-can-ask members may answer prompts or stop turns.
export const canActOnLocalConversation = (
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  sender: string
): boolean => localSenderRole(bot, source, workspaceId, owner, sender) !== null

export const localTurnAwayNotice = (
  bot: Pick<Bot, 'name' | 'paused'>,
  role: SenderRole | null
): string | null =>
  bot.paused
    ? role && botPausedSentence(bot.name, role === 'owner')
    : `Only the owner or invited people can ask ${bot.name}.`

export class LocalConnectorAdmission {
  private readonly noticeSentAt = new Map<string, number>()
  private readonly teammateLines = new Map<string, LocalConnectorContextLine[]>()
  private readonly botRelays = new Map<string, number>()

  constructor(
    readonly adapter: ChatAdapter,
    private readonly now: () => number = Date.now
  ) {}

  senderRole = (
    bot: Pick<Bot, 'members'>,
    accountId: string,
    ownerId: string | null | undefined,
    senderId: string
  ): SenderRole | null => localSenderRole(bot, this.adapter.source, accountId, ownerId, senderId)

  canAct = (
    bot: Pick<Bot, 'members'>,
    accountId: string,
    ownerId: string | null | undefined,
    senderId: string
  ): boolean => this.senderRole(bot, accountId, ownerId, senderId) !== null

  isIgnoredSender(
    author: Pick<ChatAuthor, 'id' | 'fromBot'>,
    botSenderId?: string | null
  ): boolean {
    if (!author.id || (botSenderId && author.id === botSenderId)) {
      return true
    }
    return (
      Boolean(author.fromBot) && (!this.adapter.can.hearsBots || !this.adapter.acceptsBotSenders)
    )
  }

  clearAccount(accountId: string): void {
    const prefix = `${accountId}:`
    const maps: readonly Map<string, unknown>[] = [
      this.noticeSentAt,
      this.teammateLines,
      this.botRelays
    ]
    for (const map of maps) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) {
          map.delete(key)
        }
      }
    }
  }

  evaluate(
    bot: ChatBot,
    ownerId: string | null | undefined,
    msg: InboundMessage,
    now = this.now()
  ): AdmissionDecision {
    const { accountId, place, author, text, botSenderId } = msg
    const hasContent = msg.hasContent ?? true
    const mentioned = msg.mentioned ?? false
    const isGroup = place.kind === 'group'
    const inBoundThread = isGroup && Boolean(place.threadId)
    if (
      !author.id ||
      (botSenderId && author.id === botSenderId) ||
      (isGroup && !inBoundThread && !mentioned)
    ) {
      return IGNORED
    }
    const relayKey = `${accountId}:${place.threadId ?? place.chatId}`
    if (author.fromBot) {
      if (
        !this.adapter.can.hearsBots ||
        !this.adapter.acceptsBotSenders ||
        bot.paused ||
        !hasContent
      ) {
        return IGNORED
      }
      // Ordering invariant: check and increment relay count synchronously before any await.
      const relays = this.botRelays.get(relayKey) ?? 0
      if (relays >= MAX_BOT_RELAYS) {
        return { kind: 'ignore', reason: 'relay_cap' }
      }
      this.botRelays.set(relayKey, relays + 1)
      return this.admit(accountId, place.threadId, 'member')
    }
    const rawRole = this.senderRole(bot, accountId, ownerId, author.id)
    const role = this.adapter.ownerOnly && rawRole !== 'owner' ? null : rawRole
    if (!role) {
      if (bot.paused) {
        return IGNORED
      }
      if (inBoundThread && !mentioned) {
        if (!msg.bufferTeammate || !text) {
          return IGNORED
        }
        const ctxKey = `${accountId}:${place.threadId}`
        const list = this.teammateLines.get(ctxKey) ?? []
        list.push({ userId: author.id, ...(author.name ? { name: author.name } : {}), text })
        if (list.length > MAX_TEAMMATE_CONTEXT_LINES) {
          list.shift()
        }
        this.teammateLines.set(ctxKey, list)
        return { kind: 'ignore', reason: 'teammate_buffered' }
      }
      return this.adapter.ownerOnly ? IGNORED : this.takeNotice(bot, msg, 'not_allowed', null, now)
    }
    if (inBoundThread && !mentioned && msg.addressedToOther) {
      return IGNORED
    }
    if (isGroup && !hasContent) {
      return bot.paused ? IGNORED : { kind: 'no_content', role }
    }
    if (bot.paused) {
      return this.takeNotice(bot, msg, 'bot_paused', role, now)
    }
    if (!hasContent) {
      return { kind: 'no_content', role }
    }
    this.botRelays.delete(relayKey)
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
      return { kind: 'ignore', reason: 'cooldown', noticeKind }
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
  ): AdmissionDecision {
    if (!threadId) {
      return { kind: 'admit', role, teammateContext: [], restoreTeammateContext: () => {} }
    }
    const key = `${accountId}:${threadId}`
    // Ordering invariant: read and delete buffered teammate lines synchronously before any await.
    const taken = this.teammateLines.get(key) ?? []
    this.teammateLines.delete(key)
    let restored = false
    return {
      kind: 'admit',
      role,
      teammateContext: taken,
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
