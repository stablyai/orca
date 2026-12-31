import type { LegacyBotGroup } from '#shared/bots/groups/bot-group-schema'
import Database from '../../sqlite/sync-database'
import { botGroupRoom } from '#shared/bots/groups/bot-group'
import type {
  BotGroup,
  BotGroupLatest,
  BotGroupMember,
  BotGroupMessage
} from '#shared/bots/groups/bot-group'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  BotGroupDb,
  type BotGroupLatestOrder,
  type PendingGroupTurn
} from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import {
  MAX_REPLY_ORDER,
  replyOrderSeed
} from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { BotGroupReplyStore } from '../../runtime/orchestration/db/bot-groups/bot-group-posted-replies-db'

export class BotGroupStore {
  /** False when this open couldn't index older posts' questions, so their mail must wait. */
  readonly remoteAsksIndexed: boolean
  private readonly backend: BotGroupDb
  private lastReplyOrder: number | undefined
  private readonly waitingForOrder: { reply: number }[] = []
  private nextPost = { sequence: Number.MAX_SAFE_INTEGER }
  private readonly remoteAskRoomsHydrated = new Set<string>()
  private readonly unansweredRemoteAsksByRoom = new Map<string, Set<string>>()

  constructor(source: OrchestrationDb | Database) {
    this.backend = source instanceof Database ? new BotGroupDb(source) : source.botGroups
    this.remoteAsksIndexed = this.backend.ensureBotGroupTables()
  }

  /** Groups saved with a home; one still to migrate is listed once it has one. */
  list(options?: { strict: boolean }): BotGroup[] {
    return this.backend.records.listBotGroups(options?.strict)
  }

  /** The groups as the sidebar lists them: each with its saved place and newest post. */
  listing(): BotGroup[] {
    return this.backend.records.listBotGroupListing()
  }

  // Kept beside the record, so a membership edit that writes the record back keeps them.
  setSidebarOrder(groupId: string, sidebarOrder: number): void {
    this.backend.records.setBotGroupSidebarOrder(groupId, sidebarOrder)
  }

  // Capture both boundaries before a busy read can let another post or reply pass this one.
  captureReply() {
    const endedAt = Date.now()
    const next = this.nextPost
    const turn = { reply: replyOrderSeed(endedAt) }
    this.waitingForOrder.push(turn)
    return () => {
      if (this.waitingForOrder.length) {
        let previous = this.lastReplyOrder ?? this.backend.replyIntents.storedBotGroupReplyOrder()
        for (const entry of this.waitingForOrder) {
          const order = Math.max(entry.reply, previous + 1)
          if (!Number.isSafeInteger(order) || order > MAX_REPLY_ORDER) {
            throw new RangeError('Group reply order exhausted.')
          }
          previous = entry.reply = order
        }
        this.lastReplyOrder = previous
        this.waitingForOrder.length = 0
      }
      return { endedAt, reply: turn.reply, before: next.sequence }
    }
  }

  /** Later tells whether any line was stored since, without a read. */
  watchAppends(): () => boolean {
    const next = this.nextPost
    return () => this.nextPost !== next
  }

  reserveReplyOrder(): number {
    return this.captureReply()().reply
  }

  pendingReplyIntents(...args: Parameters<BotGroupDb['replyIntents']['listBotGroupReplyIntents']>) {
    return this.backend.replyIntents.listBotGroupReplyIntents(...args)
  }

  deleteReplyIntent(order: number): void {
    this.backend.replyIntents.deleteBotGroupReplyIntent(order)
  }

  /**
   * Keeps the newer of this and the saved post; true when it was kept. Order is the room's
   * message sequence: a post is at its own, a reply just after the newest post stored when it
   * ended; replies after the same post go by the order reserved when each ended, never a clock
   * that can tie. Its text is one short line: the row shows only the start.
   */
  setLatest(groupId: string, latest: BotGroupLatest, order: BotGroupLatestOrder): boolean {
    return this.backend.records.setBotGroupLatest(groupId, latest, order)
  }

  /** Groups saved before groups had homes, which startup migrates. */
  legacy(): LegacyBotGroup[] {
    return this.backend.records.listLegacyBotGroups()
  }

  get(id: string): BotGroup {
    return this.backend.records.getBotGroup(id)
  }

  /** The group room whose current member owns this native session, as `botGroupRoom` sees it. */
  memberOf(
    sessionId: string
  ): { group: BotGroup; member: BotGroupMember; threadId: string | undefined } | null {
    for (const group of this.backend.records.listBotGroups(false, sessionId)) {
      for (const threadId of [undefined, ...(group.threads ?? []).map((thread) => thread.id)]) {
        const room = botGroupRoom(group, threadId)
        const member = room.members.find((member) => member.sessionId === sessionId)
        if (member) {
          return { group: room, member, threadId }
        }
      }
    }
    return null
  }

  room(groupId: string, threadId: string | undefined): BotGroup {
    return botGroupRoom(this.get(groupId), threadId)
  }

  put(group: BotGroup): void {
    this.backend.records.putBotGroup(group)
  }

  /** The group and everything kept for it: messages, pending sends, operation and worker links. */
  deleteGroup(groupId: string): void {
    this.backend.records.deleteBotGroup(groupId)
    const prefix = `${groupId}\0`
    for (const key of this.remoteAskRoomsHydrated) {
      if (key.startsWith(prefix)) {
        this.remoteAskRoomsHydrated.delete(key)
        this.unansweredRemoteAsksByRoom.delete(key)
      }
    }
  }

  messages(
    groupId: string,
    limit = 40,
    beforeSequence = Number.MAX_SAFE_INTEGER
  ): BotGroupMessage[] {
    return this.backend.messages.listBotGroupMessages(groupId, limit, beforeSequence)
  }

  /** One room's messages: a thread's, or the original room's when `threadId` is absent. */
  roomMessages(
    groupId: string,
    threadId: string | undefined,
    limit = 40,
    beforeSequence = Number.MAX_SAFE_INTEGER
  ): BotGroupMessage[] {
    return this.backend.messages.listBotGroupRoomMessages(groupId, threadId, limit, beforeSequence)
  }

  get roomReplies(): BotGroupReplyStore {
    return this.backend.replies
  }
  reserveReplyIntent(
    ...args: Parameters<BotGroupDb['replyIntents']['reserveBotGroupReplyIntent']>
  ) {
    return this.backend.replyIntents.reserveBotGroupReplyIntent(...args)
  }

  message(id: string): BotGroupMessage | null {
    return this.backend.messages.getBotGroupMessage(id)
  }

  /** The post that asked this remote question. */
  remoteAskMessage(requestId: string): BotGroupMessage | null {
    return this.backend.messages.getBotGroupRemoteAskMessage(requestId)
  }

  private remoteAskRoomKey(groupId: string, threadId: string | undefined): string {
    return `${groupId}\0${threadId ?? ''}`
  }

  private syncRemoteAsksForMessage(
    message: Pick<BotGroupMessage, 'groupId' | 'threadId' | 'remoteAsks'>
  ): void {
    const key = this.remoteAskRoomKey(message.groupId, message.threadId)
    if (!this.remoteAskRoomsHydrated.has(key) || !message.remoteAsks?.length) {
      return
    }
    let pending = this.unansweredRemoteAsksByRoom.get(key)
    for (const ask of message.remoteAsks) {
      const unanswered =
        (ask.state === 'sending' || ask.state === 'sent') &&
        !ask.reply &&
        !ask.stopped &&
        !ask.error
      if (unanswered) {
        pending ??= new Set<string>()
        pending.add(ask.requestId)
        this.unansweredRemoteAsksByRoom.set(key, pending)
      } else {
        pending?.delete(ask.requestId)
      }
    }
    if (pending && pending.size === 0) {
      this.unansweredRemoteAsksByRoom.delete(key)
    }
  }

  hasUnansweredRemoteAsks(groupId: string, threadId: string | undefined): boolean {
    const key = this.remoteAskRoomKey(groupId, threadId)
    if (!this.remoteAskRoomsHydrated.has(key)) {
      const pending = new Set<string>()
      let beforeSequence = Number.MAX_SAFE_INTEGER
      for (;;) {
        const page = this.roomMessages(groupId, threadId, 100, beforeSequence)
        if (page.length === 0) {
          break
        }
        for (const message of page) {
          for (const ask of message.remoteAsks ?? []) {
            if (
              (ask.state === 'sending' || ask.state === 'sent') &&
              !ask.reply &&
              !ask.stopped &&
              !ask.error
            ) {
              pending.add(ask.requestId)
            }
          }
        }
        beforeSequence = page[0].sequence
        if (page.length < 100) {
          break
        }
      }
      this.remoteAskRoomsHydrated.add(key)
      if (pending.size > 0) {
        this.unansweredRemoteAsksByRoom.set(key, pending)
      }
    }
    return (this.unansweredRemoteAsksByRoom.get(key)?.size ?? 0) > 0
  }

  operationMessage(operationId: string): BotGroupMessage | null {
    return this.backend.messages.getBotGroupOperationMessage(operationId)
  }

  /** Stores a post with each turn's pending context, owed until native admission. */
  append(
    message: Omit<BotGroupMessage, 'sequence'>,
    contexts = new Map<string, string>(),
    sidebarPreview?: (post: BotGroupMessage) => string
  ): BotGroupMessage {
    if (!sidebarPreview) {
      const stored = this.backend.messages.appendBotGroupMessage(message, contexts)
      this.nextPost.sequence = stored.sequence
      this.nextPost = { sequence: Number.MAX_SAFE_INTEGER }
      this.syncRemoteAsksForMessage(stored)
      return stored
    }
    let stored!: BotGroupMessage
    this.transaction(() => {
      stored = this.append(message, contexts)
      this.setLatest(
        stored.groupId,
        { authorName: null, text: sidebarPreview(stored), at: stored.createdAt },
        { post: stored.sequence }
      )
    })
    return stored
  }

  /** Stores a line as the room's newest, in place of any saved under its id, and takes its turns
   *  over from the lines that held them. */
  repost(message: Omit<BotGroupMessage, 'sequence'>): BotGroupMessage {
    this.backend.replies.releaseBotGroupMessage(message)
    return this.append(message)
  }

  /** A mail line's next attempt: its one turn moves to the new id, linked to the line, and an
   *  error the dead attempt settled to is dropped. */
  retarget(messageId: string, operationId: string): void {
    this.backend.messages.retargetBotGroupMessage(messageId, operationId)
  }

  bindWorker(dispatchId: string, operationId: string): void {
    this.backend.messages.bindBotGroupWorker(dispatchId, operationId)
  }

  /** The group operation that started this worker. */
  workerOperation(dispatchId: string): string | null {
    return this.backend.messages.getBotGroupWorkerOperation(dispatchId)
  }

  /** Links a message a member sent to the room turn that sent it. */
  bindPeerMail(messageId: string, operationId: string): void {
    this.backend.mail.bindBotGroupPeerMail(messageId, operationId)
  }

  /** The group operation that sent this member's message. */
  peerMailOperation(messageId: string): string | null {
    return this.backend.mail.getBotGroupPeerMailOperation(messageId)
  }

  /** Every turn, in any group, whose native admission is still owed. */
  pending(): PendingGroupTurn[] {
    return this.backend.messages.listPendingBotGroupTurns()
  }

  pendingContext(operationId: string): string | null {
    return this.backend.messages.getBotGroupPendingContext(operationId)
  }

  delivered(operationIds: readonly string[]): void {
    this.backend.messages.markBotGroupOperationsDelivered(operationIds)
  }

  transaction(work: () => void): void {
    try {
      this.backend.runBotGroupTransaction(work)
    } catch (error) {
      this.remoteAskRoomsHydrated.clear()
      this.unansweredRemoteAsksByRoom.clear()
      throw error
    }
  }

  update(message: BotGroupMessage): void {
    this.backend.messages.updateBotGroupMessage(message)
    this.syncRemoteAsksForMessage(message)
  }

  /** The newest line a member's mail turn took `mailId` on: its id is `mail:<sessionId>:<ids>[#n]`. */
  mailLine(sessionId: string, mailId: string): BotGroupMessage | null {
    return this.backend.messages.findBotGroupMailLine(sessionId, mailId)
  }
}
