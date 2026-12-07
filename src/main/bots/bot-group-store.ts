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
  deleteBotGroup,
  ensureBotGroupTables,
  getBotGroup,
  listBotGroupListing,
  listBotGroups,
  listLegacyBotGroups,
  putBotGroup,
  setBotGroupLatest,
  setBotGroupSidebarOrder,
  type BotGroupLatestOrder,
  type BotGroupStoreDbMethods,
  type PendingGroupTurn
} from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import {
  appendBotGroupMessage,
  bindBotGroupWorker,
  findBotGroupMailLine,
  getBotGroupMessage,
  getBotGroupOperationMessage,
  getBotGroupPendingContext,
  getBotGroupRemoteAskMessage,
  getBotGroupWorkerOperation,
  listBotGroupMessages,
  listBotGroupRoomMessages,
  listPendingBotGroupTurns,
  markBotGroupOperationsDelivered,
  retargetBotGroupMessage,
  runBotGroupTransaction,
  updateBotGroupMessage
} from '../runtime/orchestration/db/bot-groups/bot-group-messages-db'
import {
  bindBotGroupPeerMail,
  getBotGroupPeerMailOperation
} from '../runtime/orchestration/db/bot-groups/bot-group-peer-mail-db'
import {
  deleteBotGroupReplyIntent,
  listBotGroupReplyIntents,
  reserveBotGroupReplyIntent,
  storedBotGroupReplyOrder
} from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { botGroupReplyDbMethods } from '../runtime/orchestration/db/bot-groups/bot-group-posted-replies-db'
import { listBotGroupReplyPreviewRows } from '../runtime/orchestration/db/bot-groups/bot-group-reply-previews-db'
import { BotGroupListing } from './bot-group-listing'

export type { BotGroupLatestOrder, PendingGroupTurn }

type BotGroupStoreBackendKeys =
  | keyof typeof botGroupReplyDbMethods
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
  | 'listBotGroupReplyPreviewRows'

type BotGroupStoreBackend = {
  [K in BotGroupStoreBackendKeys]: OmitThisParameter<BotGroupStoreDbMethods[K]>
}

function isBotGroupStoreBackend(
  source: OrchestrationDb | Database | BotGroupStoreBackend
): source is BotGroupStoreBackend {
  return 'ensureBotGroupTables' in source && typeof source.ensureBotGroupTables === 'function'
}

function createRawDatabaseBackend(db: Database): BotGroupStoreBackend {
  const conn = { db, ...botGroupReplyDbMethods }
  return {
    ...conn,
    ensureBotGroupTables: () => ensureBotGroupTables.call(conn),
    listBotGroups: () => listBotGroups.call(conn),
    listBotGroupListing: () => listBotGroupListing.call(conn),
    setBotGroupSidebarOrder: (groupId, sidebarOrder) =>
      setBotGroupSidebarOrder.call(conn, groupId, sidebarOrder),
    setBotGroupLatest: (groupId, latest, order) =>
      setBotGroupLatest.call(conn, groupId, latest, order),
    storedBotGroupReplyOrder: () => storedBotGroupReplyOrder.call(conn),
    reserveBotGroupReplyIntent: (...args) => reserveBotGroupReplyIntent.call(conn, ...args),
    listBotGroupReplyIntents: (...args) => listBotGroupReplyIntents.call(conn, ...args),
    deleteBotGroupReplyIntent: (order) => deleteBotGroupReplyIntent.call(conn, order),
    listLegacyBotGroups: () => listLegacyBotGroups.call(conn),
    getBotGroup: (id) => getBotGroup.call(conn, id),
    putBotGroup: (group) => putBotGroup.call(conn, group),
    deleteBotGroup: (groupId) => deleteBotGroup.call(conn, groupId),
    listBotGroupMessages: (groupId, limit, beforeSequence) =>
      listBotGroupMessages.call(conn, groupId, limit, beforeSequence),
    listBotGroupRoomMessages: (groupId, threadId, limit, beforeSequence) =>
      listBotGroupRoomMessages.call(conn, groupId, threadId, limit, beforeSequence),
    getBotGroupMessage: (id) => getBotGroupMessage.call(conn, id),
    getBotGroupRemoteAskMessage: (requestId) => getBotGroupRemoteAskMessage.call(conn, requestId),
    getBotGroupOperationMessage: (operationId) =>
      getBotGroupOperationMessage.call(conn, operationId),
    appendBotGroupMessage: (message, contexts) =>
      appendBotGroupMessage.call(conn, message, contexts),
    retargetBotGroupMessage: (messageId, operationId) =>
      retargetBotGroupMessage.call(conn, messageId, operationId),
    bindBotGroupWorker: (dispatchId, operationId) =>
      bindBotGroupWorker.call(conn, dispatchId, operationId),
    getBotGroupWorkerOperation: (dispatchId) => getBotGroupWorkerOperation.call(conn, dispatchId),
    bindBotGroupPeerMail: (messageId, operationId) =>
      bindBotGroupPeerMail.call(conn, messageId, operationId),
    getBotGroupPeerMailOperation: (messageId) => getBotGroupPeerMailOperation.call(conn, messageId),
    listPendingBotGroupTurns: () => listPendingBotGroupTurns.call(conn),
    getBotGroupPendingContext: (operationId) => getBotGroupPendingContext.call(conn, operationId),
    markBotGroupOperationsDelivered: (operationIds) =>
      markBotGroupOperationsDelivered.call(conn, operationIds),
    runBotGroupTransaction: (work) => runBotGroupTransaction.call(conn, work),
    updateBotGroupMessage: (message) => updateBotGroupMessage.call(conn, message),
    findBotGroupMailLine: (sessionId, mailId) => findBotGroupMailLine.call(conn, sessionId, mailId),
    listBotGroupReplyPreviewRows: (groupIds) => listBotGroupReplyPreviewRows.call(conn, groupIds)
  }
}

function rawDatabase(source: OrchestrationDb | Database): Database {
  return source instanceof Database ? source : source.db
}

export class BotGroupStore {
  /** False when this open couldn't index older posts' questions, so their mail must wait. */
  readonly remoteAsksIndexed: boolean
  private readonly backend: BotGroupStoreBackend
  private readonly sidebar = new BotGroupListing()
  private lastReplyOrder: number | undefined

  constructor(source: OrchestrationDb | Database | BotGroupStoreBackend) {
    this.backend = isBotGroupStoreBackend(source)
      ? source
      : createRawDatabaseBackend(rawDatabase(source))
    this.remoteAsksIndexed = this.backend.ensureBotGroupTables()
  }

  /** Groups saved with a home; one still to migrate is listed once it has one. */
  list(): BotGroup[] {
    return this.backend.listBotGroups()
  }

  /** The groups as the sidebar lists them: each with its saved place, newest post, and optional
   *  per-bot main-timeline reply previews. */
  listing(includeReplyPreviews = false): BotGroup[] {
    const groups = this.backend.listBotGroupListing()
    if (!includeReplyPreviews) {
      return groups
    }
    const missing = this.sidebar.missingPreviews(groups)
    const rows = missing.length > 0 ? this.backend.listBotGroupReplyPreviewRows(missing) : []
    return this.sidebar.decorate(groups, rows, missing)
  }

  // Kept beside the record, so a membership edit that writes the record back keeps them.
  setSidebarOrder(groupId: string, sidebarOrder: number): void {
    this.backend.setBotGroupSidebarOrder(groupId, sidebarOrder)
  }

  /** A reply's place among replies, taken when its turn ends: strictly increasing, and at least
   *  the clock, so it also stays ahead of places saved before a restart. */
  reserveReplyOrder(): number {
    const previous = this.lastReplyOrder ?? this.backend.storedBotGroupReplyOrder()
    this.lastReplyOrder = Math.max(Date.now(), previous + 1)
    return this.lastReplyOrder
  }

  pendingReplyIntents(...args: Parameters<typeof listBotGroupReplyIntents>) {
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
    for (const group of this.list()) {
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
    this.sidebar.delete(groupId)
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
  reserveReplyIntent(...args: Parameters<typeof reserveBotGroupReplyIntent>) {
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
  append(message: Omit<BotGroupMessage, 'sequence'>, contexts = new Map<string, string>()) {
    const stored = this.backend.appendBotGroupMessage(message, contexts)
    this.sidebar.invalidate(stored)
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

  /** Links a cross-machine message sent by a member to the room turn that sent it. */
  bindPeerMail(messageId: string, operationId: string): void {
    this.backend.bindBotGroupPeerMail(messageId, operationId)
  }

  /** The group operation that sent this cross-machine message. */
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
    this.sidebar.invalidate(message)
  }

  /** The newest line a member's mail turn took `mailId` on: its id is `mail:<sessionId>:<ids>[#n]`. */
  mailLine(sessionId: string, mailId: string): BotGroupMessage | null {
    return this.backend.findBotGroupMailLine(sessionId, mailId)
  }
}
