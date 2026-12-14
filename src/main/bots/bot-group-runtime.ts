import type { z } from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { BotGroupRead, BotGroupTurnRows } from '../../shared/bots/bot-group-command-schemas'
import type {
  BotGroup,
  BotGroupCreate,
  BotGroupRenameThread,
  BotGroupSend,
  BotGroupUpdate
} from '../../shared/bots/bot-group'
import type {
  StructuredMailboxPointerHost,
  StructuredMailOwner
} from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { notifyLocalBotOwnershipGone } from '../persistence/window-ownership-item-gone'
import { BotGroupStore } from './bot-group-store'
import { migrateBotGroupHomes } from './bot-group-home-migration'
import { settleStoredRoomMail } from './bot-group-remote-answers'
import {
  createBotGroup,
  createBotGroupThread,
  deleteBotGroup,
  removeBotFromGroups,
  updateBotGroup
} from './bot-group-membership'
import { rebuildGroupMembersForAgent, retryMismatchedGroupMembers } from './bot-group-member-agent'
import {
  assertGroupQueuedMessageAllowed,
  readBotGroup,
  resumePendingGroupDeliveries,
  sendBotGroupMessage,
  type SendBotGroupMessageOptions
} from './bot-group-delivery'
import { readBotGroupTurnRows } from './bot-group-turn-rows'
import { stopBotGroup } from './bot-group-stop'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { readBotGroupReplies } from './bot-group-transcript-read'
import { renameBotGroupThread } from './bot-group-thread-rename'
import { pausedBotChatHoldsMail } from './bot-paused-mail'
import {
  assertGroupPeerScope,
  liveGroupOperation,
  groupPeerScope,
  narrowGroupMailBatch,
  recordGroupWorker,
  reserveGroupMailTurn,
  type GroupPeerScope
} from './bot-group-peer-requests'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { groupAnswerTurn, saveGroupPeerAnswer } from './bot-group-peer-answer'
import { noteGroupTurnMailed } from './bot-group-mention-handoffs'
import { botGroupRoomChat } from './bot-group-automation-run'
import { nameBotGroupMemberChats } from './bot-group-member-chat-names'
import type { BotChatLookup } from '../runtime/integrations/automations/runtime-automation-target'

const runtimes = new WeakMap<OrcaRuntimeService, BotGroupRuntime>()

/** Cached home folder ids of loaded bot groups without lazily opening SQLite on alert paths. */
export function loadedBotGroupHomeFolderIds(runtime: OrcaRuntimeService): readonly string[] {
  return runtimes.get(runtime)?.homeFolderIds() ?? []
}
/** The bot acting in the group home `workspaceKey`: the member whose chat the session is,
 *  else the room's reply bot, else its first member. */
export function groupHomeMemberBot(
  runtime: OrcaRuntimeService,
  workspaceKey: string,
  sessionId: string | undefined
): { botId: string; folderWorkspaceId: string } | undefined {
  const groups = runtimes.get(runtime)
  if (!groups?.homeFolderIds().some((id) => folderWorkspaceKey(id) === workspaceKey)) {
    return undefined
  }
  const group = groups.store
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
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  return bot ? { botId: bot.id, folderWorkspaceId: bot.folderWorkspaceId } : undefined
}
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
  if (!runtime.bots.enabled()) {
    return []
  }
  const existing = runtimes.get(runtime)
  if (existing) {
    return existing.ownershipGroupRefs()
  }
  if (!runtime.getExistingOrchestrationDb?.()) {
    return []
  }
  try {
    return runtimeBotGroups(runtime).ownershipGroupRefs()
  } catch {
    return []
  }
}

export function runtimeBotGroups(runtime: OrcaRuntimeService): BotGroupRuntime {
  let groups = runtimes.get(runtime)
  if (!groups) {
    groups = new BotGroupRuntime(runtime)
    runtimes.set(runtime, groups)
  }
  return groups
}

/** The room a group member session talks in; null for any other session. */
export function botGroupRoomOfSession(runtime: OrcaRuntimeService, sessionId: string) {
  return isBotGroupMemberSession(sessionId)
    ? runtimeBotGroups(runtime).store.memberOf(sessionId)
    : null
}

/** A member's turn ended, so its reply is in the room: the group's home reads unread until seen.
 *  Where the host owns unread it skips a room on screen; elsewhere the open room clears it. */
export function markBotGroupRoomUnread(runtime: OrcaRuntimeService, sessionId: string): void {
  const group = botGroupRoomOfSession(runtime, sessionId)?.group
  if (!group) {
    return
  }
  const facts = runtime.sidebarFacts
  if (facts) {
    facts.sortStamps.noteWorkspaceNews(folderWorkspaceKey(group.folderWorkspaceId))
    return
  }
  void runtime
    .updateFolderWorkspace(group.folderWorkspaceId, { isUnread: true, lastActivityAt: Date.now() })
    .catch((error: unknown) => console.warn('[bot-groups] could not mark a room unread', error))
}

/** After the open returns: give groups saved before homes their own, then resume the group turns a
 *  restart left between reservation and native admission. */
/** Bot rules for a chat's mail: group rules for group members, and a paused bot's chats hold
 *  theirs; other sessions pass through. */
export function botMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  return {
    mailHeld: (sessionId) => pausedBotChatHoldsMail(runtime, sessionId),
    beforeSend: (input) =>
      isBotGroupMemberSession(input.sessionId) && runtimeBotGroups(runtime).reserveMailTurn(input),
    narrowBatch: (sessionId, messages) =>
      isBotGroupMemberSession(sessionId)
        ? runtimeBotGroups(runtime).narrowMailBatch(sessionId, messages)
        : { messages, ended: [] }
  }
}

export function assertBotGroupQueuedMessageAllowed(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): void {
  if (isBotGroupMemberSession(sessionId)) {
    runtimeBotGroups(runtime).assertQueuedMessageAllowed(sessionId, messageId)
  }
}

export function isBotGroupHomeFolderWorkspace(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>>,
  folderWorkspaceId: string
): boolean {
  const orchestration = runtime.getExistingOrchestrationDb?.()
  if (!orchestration) {
    return false
  }
  return new BotGroupStore(orchestration)
    .list()
    .some((group) => group.folderWorkspaceId === folderWorkspaceId)
}

export function assertNotBotGroupHomeFolderWorkspace(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>>,
  folderWorkspaceId: string
): void {
  if (isBotGroupHomeFolderWorkspace(runtime, folderWorkspaceId)) {
    throw new Error(
      'Cannot delete a bot group home folder workspace directly. Delete the bot group instead.'
    )
  }
}

export function startBotGroupsSoon(runtime: OrcaRuntimeService, isCurrent: () => boolean): void {
  setTimeout(() => {
    // A database closed before this ran (shutdown, tests) has nothing left to start.
    const warn = (error: unknown) => console.warn('[bot-groups] start was cut short', error)
    try {
      if (isCurrent()) {
        const groups = runtimeBotGroups(runtime)
        settleStoredRoomMail(groups)
        void import('./bot-group-latest')
          .then(({ resumeBotGroupReplies }) => resumeBotGroupReplies(groups, isCurrent))
          .catch(warn)
        void migrateBotGroupHomes(groups)
          .catch(warn)
          .then(() => (isCurrent() ? retryMismatchedGroupMembers(groups) : undefined))
          .catch(warn)
          .then(() => groups.resumePending())
          .catch(warn)
          // Chats made before member chats were named after their room.
          .then(() => nameBotGroupMemberChats(groups, undefined, { kept: true }))
          .catch(warn)
      }
    } catch (error) {
      warn(error)
    }
  }, 0).unref?.()
}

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
  /** Operations whose native admission is in flight. */
  readonly deliveries = new Set<string>()
  /** Mail turns being checked for a dead attempt, last found open, or whose chat answers for them now. */
  readonly mailTurnChecks = new Map<
    string,
    { state: 'checking' | 'answered' | 'open'; at: number }
  >()

  constructor(readonly runtime: OrcaRuntimeService) {
    this.store = new BotGroupStore(runtime.getOrchestrationDb())
  }

  /** Readers re-read; open rooms of `groupId` only, when it is given (a change inside one room). */
  changed(groupId?: string): void {
    this.ownershipGroupRefsCache = null
    this.runtime.notifyBotGroupsChanged(groupId === undefined ? undefined : [groupId])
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

  refreshMemberAgentSoon = async (bot: Bot): Promise<void> => {
    await this.refreshMemberAgent(bot).catch((error: unknown) =>
      console.warn('[bots] could not move its room chats to its new agent', error)
    )
  }

  create = (input: z.infer<typeof BotGroupCreate>) => createBotGroup(this, input).then(this.named)
  update = (input: z.infer<typeof BotGroupUpdate>) => updateBotGroup(this, input).then(this.named)
  delete = (groupId: string) => deleteBotGroup(this, groupId)
  removeBot = (botId: string) => removeBotFromGroups(this, botId)
  /** Rebuilds this bot's room member chats after its agent changed, so none keeps the old agent. */
  refreshMemberAgent = (bot: Bot) => rebuildGroupMembersForAgent(this, bot)
  send = (input: z.infer<typeof BotGroupSend>, options?: SendBotGroupMessageOptions) =>
    sendBotGroupMessage(this, input, options)
  newThread = (groupId: string) =>
    createBotGroupThread(this, groupId).then((made) => ({ ...made, group: this.named(made.group) }))
  renameThread = (input: z.infer<typeof BotGroupRenameThread>) =>
    renameBotGroupThread(this, input).then(this.named)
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
  resumePending = () => resumePendingGroupDeliveries(this)
  assertQueuedMessageAllowed = (sessionId: string, operationId: string) =>
    assertGroupQueuedMessageAllowed(this, sessionId, operationId)
  peerScope = (
    sessionId: string,
    targetBotId: string,
    sending: Parameters<typeof groupPeerScope>[3]
  ) => groupPeerScope(this, sessionId, targetBotId, sending)
  assertPeerScope = (scope: GroupPeerScope | null | undefined) =>
    scope ? assertGroupPeerScope(this, scope) : undefined
  reserveMailTurn = (input: Parameters<StructuredMailboxPointerHost['send']>[0]) =>
    reserveGroupMailTurn(this, input)
  narrowMailBatch = <T extends Pick<MessageRow, 'id' | 'thread_id' | 'from_handle' | 'reply_to'>>(
    sessionId: string,
    messages: T[]
  ) => narrowGroupMailBatch(this, sessionId, messages)
  captureLiveOperation = (sessionId: string) => liveGroupOperation(this, sessionId)
  answerTurn = (sessionId: string, text: string) => groupAnswerTurn(this, sessionId, text)
  noteMailed = (operationId: string | undefined, botId: string) =>
    noteGroupTurnMailed(this, operationId, botId)
  saveAnswer = (operationId: string, text: string) => saveGroupPeerAnswer(this, operationId, text)
  recordWorker = (operation: Promise<string | null>, dispatchId: string) =>
    recordGroupWorker(this, operation, dispatchId)
}
