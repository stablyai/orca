import type { z } from 'zod'
import type {
  BotGroupRead,
  BotGroupTurnRows
} from '../../../shared/bots/groups/bot-group-command-schemas'
import type {
  BotGroup,
  BotGroupCreate,
  BotGroupDeleteThread,
  BotGroupRenameThread,
  BotGroupSend,
  BotGroupUpdate
} from '../../../shared/bots/groups/bot-group'
import type {
  StructuredMailboxPointerHost,
  StructuredMailOwner
} from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { botWorkAllowed, botWorkAttempt } from '../../runtime/construction/bot-work-allowed'
import type { BotGroupRemoteHandOffIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { botGroupRuntimes } from './bot-group-runtime-registry'
import { notifyLocalBotOwnershipGone } from '../../persistence/window-ownership-item-gone'
import { BotGroupStore } from './bot-group-store'
import { QueuedMessageAdmissionUnavailableError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import {
  assertGroupQueuedMessageAllowed,
  isGroupTurnReadFailure,
  settleWithdrawnGroupTurns
} from './bot-group-stopped-turn'
import { retryBotGroupRecovery } from './bot-group-recovery'
import {
  createBotGroup,
  createBotGroupThread,
  deleteBotGroup,
  deleteBotGroupThread,
  removeBotFromGroups,
  updateBotGroup
} from './bot-group-membership'
import { openGroupRoomTabs, type BotGroupRoomTabOptions } from './bot-group-room-tabs'
import {
  readBotGroup,
  deliverTurn,
  sendBotGroupMessage,
  type SendBotGroupMessageOptions
} from './bot-group-delivery'
import { readBotGroupTurnRows } from './bot-group-turn-rows'
import { stopBotGroup } from './bot-group-stop'
import type { BotGroupTranscript } from '../../../shared/bots/groups/bot-group-transcript'
import { readBotGroupReplies } from './bot-group-transcript-read'
import { renameBotGroupThread } from './bot-group-thread-rename'
import { groupMailHeld, holdGroupMailForRecheck } from './bot-group-held-mail'
import { isGroupStorageBusy } from './bot-group-write-retry'
import {
  assertGroupPeerScope,
  liveGroupOperation,
  groupPeerScope,
  narrowGroupMailBatch,
  recordGroupWorker,
  reserveGroupMailTurn,
  type GroupPeerScope
} from './bot-group-peer-requests'
import { groupAnswerTurn, saveGroupPeerAnswer, type GroupAnswerTurn } from './bot-group-peer-answer'
import { handOffRemoteAnswerMentions, noteGroupTurnMailed } from './bot-group-mention-handoffs'
import type { GroupTurnOperation } from './bot-group-turn-operation'
import { botGroupRoomChat } from './bot-group-automation-run'
import { nameBotGroupMemberChats } from './bot-group-member-chat-names'
import type { BotChatLookup } from '../../runtime/integrations/automations/runtime-automation-target'

export { startBotGroupsSoon } from './bot-group-recovery'

/** `homeChat`, also finding the group rooms a bot is a member of, where its automations may run. */
export function withGroupRoomChats(
  runtime: OrcaRuntimeService,
  homeChat: BotChatLookup
): BotChatLookup {
  return async (bot, id) =>
    botGroupRoomChat(runtimeBotGroups(runtime), bot, id) ?? homeChat(bot, id)
}

/** Cached snapshot of local bot groups for ownership checks without opening SQLite or querying when Bots is off. */
export function listLocalBotGroupsForOwnership(
  runtime: OrcaRuntimeService
): readonly Pick<BotGroup, 'id' | 'folderWorkspaceId' | 'name'>[] {
  if (!runtime.parts.bots.records.enabled()) {
    return []
  }
  try {
    if (
      !botGroupRuntimes.has(runtime) &&
      !runtime.parts.orchestration.getExistingOrchestrationDb()
    ) {
      return []
    }
    return runtimeBotGroups(runtime).ownershipGroupRefs()
  } catch (error) {
    console.warn('[bot-groups] could not read room ownership', error)
    return []
  }
}

export function runtimeBotGroups(runtime: OrcaRuntimeService): BotGroupRuntime {
  let groups = botGroupRuntimes.get(runtime)
  if (!groups?.ownsDatabase()) {
    groups = new BotGroupRuntime(runtime)
    botGroupRuntimes.set(runtime, groups)
  }
  retryBotGroupRecovery(groups)
  return groups
}

/** The room a group member session talks in; null for any other session. */
export function botGroupRoomOfSession(runtime: OrcaRuntimeService, sessionId: string) {
  return isBotGroupMemberSession(sessionId)
    ? runtimeBotGroups(runtime).store.memberOf(sessionId)
    : null
}

/** Bot rules for a chat's mail: group rules for group members, and a paused bot's chats hold
 *  theirs; other sessions pass through. */
export function botMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  return {
    mailHeld: (id, mailbox) => groupMailHeld(runtime, id, mailbox),
    beforeSend: (input) =>
      isBotGroupMemberSession(input.sessionId) && runtimeBotGroups(runtime).reserveMailTurn(input),
    narrowBatch: (sessionId, messages, mailbox) => {
      if (!isBotGroupMemberSession(sessionId)) {
        return { messages, ended: [] }
      }
      try {
        return narrowGroupMailBatch(runtimeBotGroups(runtime), sessionId, messages)
      } catch (error) {
        if (!isGroupStorageBusy(error)) {
          throw error
        }
        holdGroupMailForRecheck(runtime, sessionId, mailbox)
        return { messages: [], ended: [], held: true }
      }
    }
  }
}

export function assertBotGroupQueuedMessageAllowed(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): void {
  try {
    if (isBotGroupMemberSession(sessionId)) {
      runtimeBotGroups(runtime).assertQueuedMessageAllowed(sessionId, messageId)
    }
  } catch (error) {
    throw isGroupTurnReadFailure(error) ? new QueuedMessageAdmissionUnavailableError(error) : error
  }
}

export {
  isBotGroupHomeFolderWorkspace,
  assertNotBotGroupHomeFolderWorkspace
} from './bot-group-home-migration'

/** One host's group rooms: the store plus the per-room queue and in-flight deliveries. */
export class BotGroupRuntime {
  readonly store: BotGroupStore
  private readonly homeFolderIdSet = new Set<string>()
  private homeFolderIdSnapshot: readonly string[] = []
  private ownershipGroupRefsCache:
    | readonly Pick<BotGroup, 'id' | 'folderWorkspaceId' | 'name'>[]
    | null = null
  /** Serializes membership, send and stop per room. */
  readonly queues = new Map<string, Promise<void>>()
  readonly pendingHomes = new Set<string>()
  /** Operations whose native admission is in flight. */
  readonly deliveries = new Set<string>()
  /** Threads currently closing sessions before committing deletion; turns wait until settled. */
  private readonly deletingThreads = new Map<string, Promise<void>>()
  /** Session ids of threads currently closing before deletion; holds incoming mail until settled. */
  readonly deletingSessionIds = new Set<string>()

  threadDeletionInFlight(groupId: string, threadId: string): Promise<void> | undefined {
    return this.deletingThreads.get(`${groupId}\0${threadId}`)
  }

  isDeletingThread(groupId: string, threadId: string): boolean {
    return this.deletingThreads.has(`${groupId}\0${threadId}`)
  }

  beginThreadDeletion(
    groupId: string,
    threadId: string,
    sessionIds: readonly string[]
  ): () => void {
    const key = `${groupId}\0${threadId}`
    let settle!: () => void
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    this.deletingThreads.set(key, settled)
    for (const sessionId of sessionIds) {
      this.deletingSessionIds.add(sessionId)
    }
    return () => {
      if (this.deletingThreads.get(key) === settled) {
        this.deletingThreads.delete(key)
      }
      for (const sessionId of sessionIds) {
        this.deletingSessionIds.delete(sessionId)
      }
      settle()
    }
  }
  /** Mail turns being checked for a dead attempt, last found open, or whose chat answers for them now. */
  readonly mailTurnChecks = new Map<
    string,
    { state: 'checking' | 'answered' | 'open'; at: number }
  >()

  constructor(
    readonly runtime: OrcaRuntimeService,
    readonly db = runtime.parts.orchestration.getOrchestrationDb()
  ) {
    this.store = new BotGroupStore(db)
  }

  readonly ownsDatabase = () =>
    !this.db.isClosed && this.runtime.parts.orchestration.getOrchestrationDb() === this.db

  /** Readers re-read; open rooms of `groupId` only, when it is given (a change inside one room). */
  changed(groupId?: string): void {
    this.ownershipGroupRefsCache = null
    this.runtime.parts.bots.notifyBotGroupsChanged(groupId === undefined ? undefined : [groupId])
  }

  ownershipGroupRefs(): readonly Pick<BotGroup, 'id' | 'folderWorkspaceId' | 'name'>[] {
    if (this.ownershipGroupRefsCache === null) {
      this.ownershipGroupRefsCache = this.store.list().map((group) => ({
        id: group.id,
        folderWorkspaceId: group.folderWorkspaceId,
        name: group.name
      }))
    }
    return this.ownershipGroupRefsCache
  }

  homeMemberBot(workspaceKey: string, sessionId?: string) {
    if (!this.homeFolderIds().some((id) => folderWorkspaceKey(id) === workspaceKey)) {
      return undefined
    }
    const group = this.store
      .list()
      .find((g) => folderWorkspaceKey(g.folderWorkspaceId) === workspaceKey)
    if (!group) {
      return undefined
    }
    const members = botGroupRoomMembers(group).flat()
    const botId =
      members.find((member) => member.sessionId === sessionId)?.botId ??
      (group.replyMode.kind === 'bot' ? group.replyMode.botId : undefined) ??
      members[0]?.botId
    const bot = this.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
    return bot ? { botId: bot.id, folderWorkspaceId: bot.folderWorkspaceId } : undefined
  }

  homeFolderIds(): readonly string[] {
    return this.homeFolderIdSnapshot
  }

  trackHomeFolderId(folderWorkspaceId: string): void {
    if (folderWorkspaceId && !this.homeFolderIdSet.has(folderWorkspaceId)) {
      this.homeFolderIdSet.add(folderWorkspaceId)
      this.homeFolderIdSnapshot = [...this.homeFolderIdSet]
      this.ownershipGroupRefsCache = null
    }
  }

  untrackHomeFolderId(folderWorkspaceId: string): void {
    if (this.homeFolderIdSet.delete(folderWorkspaceId)) {
      this.homeFolderIdSnapshot = [...this.homeFolderIdSet]
      this.ownershipGroupRefsCache = null
      notifyLocalBotOwnershipGone(folderWorkspaceId)
    }
  }

  /** Names the members' chats after their rooms, once `group` is saved with new members or names. */
  readonly named = (group: BotGroup): BotGroup => {
    void nameBotGroupMemberChats(this, [group]).catch((error: unknown) =>
      console.warn('[bot-groups] naming member chats failed', error)
    )
    return group
  }

  create = async (input: z.infer<typeof BotGroupCreate>, options?: BotGroupRoomTabOptions) => {
    const group = this.named(await createBotGroup(this, input))
    if (options?.openTab) {
      await openGroupRoomTabs(this, group)
    }
    return group
  }
  update = (input: z.infer<typeof BotGroupUpdate>) => updateBotGroup(this, input).then(this.named)
  delete = (groupId: string) => deleteBotGroup(this, groupId)
  removeBot = (botId: string, isGone?: () => boolean) => removeBotFromGroups(this, botId, isGone)
  send = (input: z.infer<typeof BotGroupSend>, options?: SendBotGroupMessageOptions) =>
    sendBotGroupMessage(this, input, options)
  newThread = async (groupId: string, options?: BotGroupRoomTabOptions) => {
    const made = await createBotGroupThread(this, groupId)
    const group = this.named(made.group)
    if (options?.openTab) {
      await openGroupRoomTabs(this, group, made.threadId)
    }
    return { ...made, group }
  }
  renameThread = (input: z.infer<typeof BotGroupRenameThread>) =>
    renameBotGroupThread(this, input).then(this.named)
  deleteThread = (input: z.infer<typeof BotGroupDeleteThread>) => deleteBotGroupThread(this, input)
  read = (params: z.infer<typeof BotGroupRead>): BotGroupTranscript => {
    const { groupId, threadId, includeReplies, replyRange } = params
    if (includeReplies && replyRange) {
      return readBotGroupReplies(this, groupId, threadId, replyRange)
    }
    const page = readBotGroup(this, groupId, params.beforeSequence, threadId)
    return includeReplies
      ? { ...page, replyCursor: this.store.roomReplies.latestBotGroupReplyId(groupId, threadId) }
      : page
  }
  turnRows = (params: z.infer<typeof BotGroupTurnRows>, signal?: AbortSignal) =>
    readBotGroupTurnRows(this, params.groupId, params.operationId, params.threadId, signal)
  stop = (groupId: string, botId?: string, threadId?: string) =>
    stopBotGroup(this, groupId, botId, threadId)
  /** Replay the reserved operation id so a crash after admission never duplicates the turn. */
  resumePending(isCurrent: () => boolean): void {
    if (!isCurrent() || !this.runtime.parts.bots.records.enabled()) {
      return
    }
    for (const { message, turn } of this.store.pending()) {
      if (this.pendingHomes.has(message.groupId)) {
        continue
      }
      const group = this.db.botGroups.records.readBotGroupRecord(message.groupId)
      if (group === 'missing') {
        this.store.delivered([turn.operationId])
      } else if (group !== 'unreadable') {
        void deliverTurn(this, message, turn, undefined, isCurrent)
      }
    }
  }

  assertQueuedMessageAllowed = (sessionId: string, operationId: string) =>
    assertGroupQueuedMessageAllowed(this, sessionId, operationId)
  settleWithdrawnTurns = (sessionId: string, operationIds: readonly string[]) =>
    settleWithdrawnGroupTurns(this, sessionId, operationIds)
  peerScope = (
    sessionId: string,
    targetBotId: string,
    sending: Parameters<typeof groupPeerScope>[3]
  ) => groupPeerScope(this, sessionId, targetBotId, sending)
  assertPeerScope = (scope: GroupPeerScope | null | undefined) =>
    scope ? assertGroupPeerScope(this, scope) : undefined
  reserveMailTurn = (input: Parameters<StructuredMailboxPointerHost['send']>[0]) =>
    reserveGroupMailTurn(this, input)
  captureLiveOperation = async (sessionId: string) =>
    (await liveGroupOperation(this, sessionId))?.operationId ?? null
  answerTurn = (sessionId: string, text: string) => groupAnswerTurn(this, sessionId, text)
  noteMailed = (sent: GroupTurnOperation | null | undefined, botId: string, messageId: string) => {
    noteGroupTurnMailed(this, sent, botId)
    if (sent) {
      this.store.bindPeerMail(messageId, sent.operationId)
    }
  }
  saveAnswer = (turn: GroupAnswerTurn, text: string) => saveGroupPeerAnswer(this, turn, text)
  /** A remote member's answer reached the room: members its whole body names take their turns. */
  remoteAnswerPlaced = (intent: BotGroupRemoteHandOffIntent): void => {
    const settle = (): void => {
      const allowed = botWorkAllowed(this.runtime, settle)
      const isCurrent = botWorkAttempt(() => !isHostShuttingDown() && this.ownsDatabase(), allowed)
      if (!isCurrent()) {
        return
      }
      void handOffRemoteAnswerMentions(this, intent, isCurrent).catch((error: unknown) => {
        console.warn('[bot-groups] could not hand off a remote answer', error)
        void import('./bot-group-latest')
          .then(({ retryBotGroupReplies }) => retryBotGroupReplies(this))
          .catch(() => undefined)
      })
    }
    settle()
  }
  recordWorker = (operation: string | null, dispatchId: string) =>
    recordGroupWorker(this, operation, dispatchId)
}
