// Shared desktop connector admission: authorization, paused/not-allowed cooldowns, teammate buffer, and mention/thread rules.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { botPausedSentence } from '../../shared/connectors/connector-failure-copy'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'

export type LocalConnectorSource = 'lark' | 'telegram' | 'imessage'
export type SenderRole = 'owner' | 'member'
export type AdmissionNoticeKind = 'not_allowed' | 'bot_paused'
export type ChatBot = Pick<Bot, 'name' | 'paused' | 'members'>
export type ChatPlace = {
  readonly kind: 'dm' | 'group'
  readonly chatId: string
  readonly threadId?: string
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
  readonly addressedToOther?: boolean
  readonly bufferTeammate?: boolean
  readonly botSenderId?: string | null
}

export const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
export const MAX_TEAMMATE_CONTEXT_LINES = 20

export type LocalConnectorContextLine = { userId: string; name?: string; text: string }

export type AdmissionDecision =
  | { kind: 'ignore'; noticeKind?: AdmissionNoticeKind }
  | { kind: 'no_content'; role: SenderRole }
  | { kind: 'notice'; noticeKind: AdmissionNoticeKind; text: string; releaseNotice: () => void }
  | {
      kind: 'admit'
      role: SenderRole
      teammateContext: LocalConnectorContextLine[]
      restoreTeammateContext: () => void
    }

const IGNORED: AdmissionDecision = { kind: 'ignore' }
const SENDER_PROBE_BOT: ChatBot = { name: '', paused: false, members: [] }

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
    (m) =>
      botMemberSource(m) === source &&
      m.kind !== 'group' &&
      m.id === sender &&
      m.workspaceId === workspaceId
  )
    ? 'member'
    : null
}

/** Whether `chatId` is explicitly listed as an allowed group on this connector workspace. */
export function localGroupAllowed(
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  chatId: string
): boolean {
  return bot.members.some(
    (m) =>
      botMemberSource(m) === source &&
      m.kind === 'group' &&
      m.id === chatId &&
      m.workspaceId === workspaceId
  )
}

/** Whether a human sender's attachments in a group chat may be included or downloaded. */
export const canIncludeLocalGroupAttachments = (
  bot: Pick<Bot, 'members'>,
  source: ConnectorSource,
  workspaceId: string,
  owner: string | null | undefined,
  chatId: string,
  senderId: string
): boolean =>
  localSenderRole(bot, source, workspaceId, owner, senderId) !== null ||
  localGroupAllowed(bot, source, workspaceId, chatId)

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

function deletePrefixed(map: Map<string, unknown>, prefix: string): void {
  for (const key of map.keys()) {
    if (key.startsWith(prefix)) {
      map.delete(key)
    }
  }
}

export class LocalConnectorAdmission {
  private readonly noticeSentAt = new Map<string, number>()
  private readonly teammateLines = new Map<string, LocalConnectorContextLine[]>()

  constructor(
    readonly source: LocalConnectorSource,
    private readonly options: { ownerOnly?: boolean; now?: () => number } = {}
  ) {}

  isIgnoredSender(
    author: Pick<ChatAuthor, 'id' | 'fromBot'>,
    botSenderId?: string | null
  ): boolean {
    return (
      this.evaluate(SENDER_PROBE_BOT, author.id, {
        accountId: '',
        botSenderId,
        place: { kind: 'dm', chatId: '' },
        author,
        text: null
      }).kind === 'ignore'
    )
  }

  clearTeammateContext(accountId: string): void {
    deletePrefixed(this.teammateLines, `${accountId}:`)
  }

  clearAccount(accountId: string): void {
    const prefix = `${accountId}:`
    deletePrefixed(this.noticeSentAt, prefix)
    deletePrefixed(this.teammateLines, prefix)
  }

  evaluate(
    bot: ChatBot,
    ownerId: string | null | undefined,
    msg: InboundMessage,
    now = (this.options.now ?? Date.now)()
  ): AdmissionDecision {
    const { accountId, place, author, text, botSenderId } = msg
    const hasContent = msg.hasContent ?? true
    const mentioned = msg.mentioned ?? false
    const isGroup = place.kind === 'group'
    const inBoundThread = isGroup && Boolean(place.threadId)
    if (
      !author.id ||
      author.fromBot ||
      (botSenderId && author.id === botSenderId) ||
      (isGroup && !inBoundThread && !mentioned)
    ) {
      return IGNORED
    }
    const personalRole = localSenderRole(bot, this.source, accountId, ownerId, author.id)
    const rawRole =
      personalRole ??
      (isGroup && mentioned && localGroupAllowed(bot, this.source, accountId, place.chatId)
        ? 'member'
        : null)
    const role = this.options.ownerOnly && rawRole !== 'owner' ? null : rawRole
    if (!role) {
      if (bot.paused) {
        return IGNORED
      }
      if (inBoundThread && !mentioned) {
        if (msg.bufferTeammate && text) {
          const ctxKey = `${accountId}:${place.threadId}`
          const list = this.teammateLines.get(ctxKey) ?? []
          list.push({ userId: author.id, ...(author.name ? { name: author.name } : {}), text })
          if (list.length > MAX_TEAMMATE_CONTEXT_LINES) {
            list.shift()
          }
          this.teammateLines.set(ctxKey, list)
        }
        return IGNORED
      }
      return this.options.ownerOnly ? IGNORED : this.takeNotice(bot, msg, 'not_allowed', null, now)
    }
    if (inBoundThread && !mentioned && msg.addressedToOther) {
      return IGNORED
    }
    if (bot.paused) {
      return this.takeNotice(bot, msg, 'bot_paused', role, now)
    }
    if (!hasContent) {
      return { kind: 'no_content', role }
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
