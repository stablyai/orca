import { WORKSPACE_SESSION } from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import type { LegacyBotGroup } from '../../shared/bots/bot-group-schema'
import Database from '../sqlite/sync-database'
import { botGroupRoom } from '../../shared/bots/bot-group'
import type {
  BotGroup,
  BotGroupLatest,
  BotGroupMember,
  BotGroupMessage
} from '../../shared/bots/bot-group'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  botGroupStoreConnection,
  type BotGroupLatestOrder,
  type BotGroupStoreDbMethods,
  type PendingGroupTurn
} from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import {
  MAX_REPLY_ORDER,
  replyOrderSeed
} from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { botGroupReplyDbMethods } from '../runtime/orchestration/db/bot-groups/bot-group-posted-replies-db'

export type { BotGroupLatestOrder, PendingGroupTurn }

type BotGroupStoreBackendKeys =
  | keyof typeof botGroupReplyDbMethods
  | 'getWorkspaceSession'
  | 'listGroupExecutionSeats'
  | 'ensureBotGroupTables'
  | 'listBotGroups'
  | 'listBotGroupListing'
  | 'setBotGroupSidebarOrder'
  | 'setBotGroupLatest'
  | 'storedBotGroupReplyOrder'
  | 'reserveBotGroupReplyIntent'
  | 'listBotGroupReplyIntents'
  | 'deleteBotGroupReplyIntent'
  | 'listLegacyBotGroups'
  | 'getBotGroup'
  | 'putBotGroup'
  | 'deleteBotGroup'
  | 'listBotGroupMessages'
  | 'listBotGroupRoomMessages'
  | 'getBotGroupMessage'
  | 'getBotGroupRemoteAskMessage'
  | 'getBotGroupOperationMessage'
  | 'appendBotGroupMessage'
  | 'retargetBotGroupMessage'
  | 'bindBotGroupWorker'
  | 'getBotGroupWorkerOperation'
  | 'bindBotGroupPeerMail'
  | 'getBotGroupPeerMailOperation'
  | 'listPendingBotGroupTurns'
  | 'getBotGroupPendingContext'
  | 'markBotGroupOperationsDelivered'
  | 'runBotGroupTransaction'
  | 'updateBotGroupMessage'
  | 'findBotGroupMailLine'

type BotGroupStoreBackend = {
  [K in BotGroupStoreBackendKeys]: OmitThisParameter<BotGroupStoreDbMethods[K]>
}

function isBotGroupStoreBackend(
  source: OrchestrationDb | Database | BotGroupStoreBackend
): source is BotGroupStoreBackend {
  return 'ensureBotGroupTables' in source && typeof source.ensureBotGroupTables === 'function'
}

function rawDatabase(source: OrchestrationDb | Database): Database {
  return source instanceof Database ? source : source.db
}

export class BotGroupStore {
  /** False when this open couldn't index older posts' questions, so their mail must wait. */
  readonly remoteAsksIndexed: boolean
  private readonly backend: BotGroupStoreBackend
  private lastReplyOrder: number | undefined
  private readonly waitingForOrder: { reply: number }[] = []
  private nextPost = { sequence: Number.MAX_SAFE_INTEGER }

  constructor(source: OrchestrationDb | Database | BotGroupStoreBackend) {
    this.backend = isBotGroupStoreBackend(source)
      ? source
      : botGroupStoreConnection(rawDatabase(source))
    this.remoteAsksIndexed = this.backend.ensureBotGroupTables()
  }

  /** Groups saved with a home; one still to migrate is listed once it has one. */
  list(options?: { strict: boolean }): BotGroup[] {
    return this.backend.listBotGroups(options?.strict)
  }

  /** The groups as the sidebar lists them: each with its saved place and newest post. */
  listing(): BotGroup[] {
    return this.backend.listBotGroupListing()
  }

  // Kept beside the record, so a membership edit that writes the record back keeps them.
  setSidebarOrder(groupId: string, sidebarOrder: number): void {
    this.backend.setBotGroupSidebarOrder(groupId, sidebarOrder)
  }

  // Capture both boundaries before a busy read can let another post or reply pass this one.
  captureReply() {
    const endedAt = Date.now()
    const next = this.nextPost
    const turn = { reply: replyOrderSeed(endedAt) }
    this.waitingForOrder.push(turn)
    return () => {
      if (this.waitingForOrder.length) {
        let previous = this.lastReplyOrder ?? this.backend.storedBotGroupReplyOrder()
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

  reserveReplyOrder(): number {
    return this.captureReply()().reply
  }

  pendingReplyIntents(...args: Parameters<BotGroupStoreBackend['listBotGroupReplyIntents']>) {
    return this.backend.listBotGroupReplyIntents(...args)
  }

  deleteReplyIntent(order: number): void {
    this.backend.deleteBotGroupReplyIntent(order)
  }

  /**
   * Keeps the newer of this and the saved post; true when it was kept. Order is the room's
   * message sequence: a post is at its own, a reply just after the newest post stored when it
   * ended; replies after the same post go by the order reserved when each ended, never a clock
   * that can tie. Its text is one short line: the row shows only the start.
   */
  setLatest(groupId: string, latest: BotGroupLatest, order: BotGroupLatestOrder): boolean {
    return this.backend.setBotGroupLatest(groupId, latest, order)
  }

  /** Groups saved before groups had homes, which startup migrates. */
  legacy(): LegacyBotGroup[] {
    return this.backend.listLegacyBotGroups()
  }

  get(id: string): BotGroup {
    return this.backend.getBotGroup(id)
  }

  /** The group room whose current member owns this native session, as `botGroupRoom` sees it. */
  memberOf(
    sessionId: string
  ): { group: BotGroup; member: BotGroupMember; threadId: string | undefined } | null {
    if (sessionId.startsWith(WORKSPACE_SESSION)) {
      const route = this.backend.getWorkspaceSession(sessionId)
      if (!route) {
        return null
      }
      const threadId = route.roomId === route.groupId ? undefined : route.roomId
      const group = this.get(route.groupId)
      if (threadId && !group.threads?.some((t) => t.id === threadId)) {
        return null
      }
      const room = botGroupRoom(group, threadId)
      const seat = room.members.find((m) => m.botId === route.botId && m.sessionId === route.member)
      if (!seat) {
        return null
      }
      const peers = this.backend
        .listGroupExecutionSeats(group.id)
        .filter(
          (row) =>
            row.roomId === route.roomId &&
            row.serviceId === route.serviceId &&
            row.revision === route.revision
        )
      const members = room.members.map((m) => {
        const peer = peers.find((row) => row.botId === m.botId && row.member === m.sessionId)
        return peer ? { ...m, sessionId: peer.sessionId } : m
      })
      const member = members.find((m) => m.sessionId === sessionId)
      if (!member) {
        return null
      }
      return {
        member,
        threadId,
        group: { ...room, members }
      }
    }
    for (const group of this.backend.listBotGroups(false, sessionId)) {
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
    this.backend.putBotGroup(group)
  }

  /** The group and everything kept for it: messages, pending sends, operation and worker links. */
  deleteGroup(groupId: string): void {
    this.backend.deleteBotGroup(groupId)
  }

  messages(
    groupId: string,
    limit = 40,
    beforeSequence = Number.MAX_SAFE_INTEGER
  ): BotGroupMessage[] {
    return this.backend.listBotGroupMessages(groupId, limit, beforeSequence)
  }

  /** One room's messages: a thread's, or the original room's when `threadId` is absent. */
  roomMessages(
    groupId: string,
    threadId: string | undefined,
    limit = 40,
    beforeSequence = Number.MAX_SAFE_INTEGER
  ): BotGroupMessage[] {
    return this.backend.listBotGroupRoomMessages(groupId, threadId, limit, beforeSequence)
  }

  get roomReplies(): Pick<BotGroupStoreBackend, keyof typeof botGroupReplyDbMethods> {
    return this.backend
  }
  reserveReplyIntent(...args: Parameters<BotGroupStoreBackend['reserveBotGroupReplyIntent']>) {
    return this.backend.reserveBotGroupReplyIntent(...args)
  }

  message(id: string): BotGroupMessage | null {
    return this.backend.getBotGroupMessage(id)
  }

  /** The post that asked this remote question. */
  remoteAskMessage(requestId: string): BotGroupMessage | null {
    return this.backend.getBotGroupRemoteAskMessage(requestId)
  }

  operationMessage(operationId: string): BotGroupMessage | null {
    return this.backend.getBotGroupOperationMessage(operationId)
  }

  /** Stores a post with each turn's pending context, owed until native admission. */
  append(
    message: Omit<BotGroupMessage, 'sequence'>,
    contexts = new Map<string, string>(),
    sidebarPreview?: (post: BotGroupMessage) => string
  ): BotGroupMessage {
    if (!sidebarPreview) {
      const stored = this.backend.appendBotGroupMessage(message, contexts)
      this.nextPost.sequence = stored.sequence
      this.nextPost = { sequence: Number.MAX_SAFE_INTEGER }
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

  /** A mail line's next attempt: its one turn moves to the new id, linked to the line, and an
   *  error the dead attempt settled to is dropped. */
  retarget(messageId: string, operationId: string): void {
    this.backend.retargetBotGroupMessage(messageId, operationId)
  }

  bindWorker(dispatchId: string, operationId: string): void {
    this.backend.bindBotGroupWorker(dispatchId, operationId)
  }

  /** The group operation that started this worker. */
  workerOperation(dispatchId: string): string | null {
    return this.backend.getBotGroupWorkerOperation(dispatchId)
  }

  /** Links a message a member sent to the room turn that sent it. */
  bindPeerMail(messageId: string, operationId: string): void {
    this.backend.bindBotGroupPeerMail(messageId, operationId)
  }

  /** The group operation that sent this member's message. */
  peerMailOperation(messageId: string): string | null {
    return this.backend.getBotGroupPeerMailOperation(messageId)
  }

  /** Every turn, in any group, whose native admission is still owed. */
  pending(): PendingGroupTurn[] {
    return this.backend.listPendingBotGroupTurns()
  }

  pendingContext(operationId: string): string | null {
    return this.backend.getBotGroupPendingContext(operationId)
  }

  delivered(operationIds: readonly string[]): void {
    this.backend.markBotGroupOperationsDelivered(operationIds)
  }

  transaction(work: () => void): void {
    this.backend.runBotGroupTransaction(work)
  }

  update(message: BotGroupMessage): void {
    this.backend.updateBotGroupMessage(message)
  }

  /** The newest line a member's mail turn took `mailId` on: its id is `mail:<sessionId>:<ids>[#n]`. */
  mailLine(sessionId: string, mailId: string): BotGroupMessage | null {
    return this.backend.findBotGroupMailLine(sessionId, mailId)
  }
}
