import { botGroupRoomMembers } from '#shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { onHostShutdown } from '../../host/host-shutdown-state'
import type { captureFolderWorkspaceReads } from '../../persistence/restoring-sessions/folder-workspace-write-options'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { WindowOwnershipResumeRuntime } from '../../runtime/window-ownership/window-ownership-resume'
import {
  shouldMarkGroupUnreadOnReply,
  type BotGroupNotificationCheckContext,
  type BotGroupReplyNotificationCheckOptions
} from './bot-group-notification-policy'
import type { BotGroupRuntime } from './bot-group-runtime'
import { markGroupUnread, type GroupUnreadRuntime } from './bot-group-unread'
import { retryBotGroupWrite } from './bot-group-write-retry'

type DeferredUnreadRuntime = GroupUnreadRuntime &
  BotGroupNotificationCheckContext['runtime'] &
  WindowOwnershipResumeRuntime

type DeferredUnreadGroupsContext = {
  runtime: DeferredUnreadRuntime
  ownsDatabase: () => boolean
  db: Pick<BotGroupRuntime['db'], 'db' | 'isClosed' | 'botGroups'>
  store: BotGroupNotificationCheckContext['store']
}

type WorkspaceViewTracker = {
  seen: (id: string) => boolean
  dispose: () => void
}

type ReadSinceCheck = ReturnType<typeof captureFolderWorkspaceReads>

type DeferredGroupUnreadEntry = {
  groupId: string
  threadId: string | undefined
  folderWorkspaceId: string
  at: number
  sessionId?: string
  botId?: string
  readSince?: ReadSinceCheck
  views?: WorkspaceViewTracker
}

type ParkedReplyUnread = {
  sessionId: string
  botId?: string
  readSince: ReadSinceCheck
  views?: WorkspaceViewTracker
}

function roomKey(groupId: string, threadId: string | undefined): string {
  return `${groupId}\0${threadId ?? ''}`
}

export function scheduleGroupRoomUnread(args: {
  runtime: GroupUnreadRuntime
  groups: Pick<DeferredUnreadGroupsContext, 'ownsDatabase' | 'db'> & {
    runtime: WindowOwnershipResumeRuntime
  }
  group: { id: string; folderWorkspaceId: string }
  sessionId?: string
  at: number
  delayed: boolean
  readSince?: ReadSinceCheck
  views?: WorkspaceViewTracker
}): void {
  const { runtime, groups, group, sessionId, at, delayed, readSince, views } = args
  const id = group.folderWorkspaceId
  const key = folderWorkspaceKey(id)
  // A failed stamp can outlive the reply intent. Keep observing views until it settles.
  void retryBotGroupWrite(
    groups,
    async (retry) => {
      const store = delayed || retry ? runtime.parts.host.requireStore() : undefined
      const workspace = store?.getFolderWorkspace(id)
      if (
        ((delayed || retry) && views?.seen(key)) ||
        (workspace && readSince?.(workspace)) ||
        (store && (!workspace || workspace.isArchived))
      ) {
        return
      }
      if (retry) {
        const room = groups.db.botGroups.records.readBotGroupRecord(group.id)
        if (room === 'unreadable') {
          throw new Error('Group ownership is unavailable.')
        }
        if (
          room === 'missing' ||
          room.folderWorkspaceId !== id ||
          (sessionId !== undefined &&
            !botGroupRoomMembers(room).some((members) =>
              members.some((m) => m.sessionId === sessionId)
            ))
        ) {
          return
        }
      }
      await markGroupUnread(runtime, id, at)
    },
    () => true
  )
    .catch((error: unknown) => console.warn('[bot-groups] could not mark a room unread', error))
    .finally(() => views?.dispose())
}

/** Tracks per-room deferred unread news in final-completion mode across handoffs, remote asks, recovery, and child work. */
export class BotGroupDeferredUnread {
  private readonly rooms = new Map<string, DeferredGroupUnreadEntry>()
  private readonly parked = new Map<number, ParkedReplyUnread>()
  private stopShutdown?: () => void

  constructor() {
    this.stopShutdown = onHostShutdown(() => this.disposeAll())
  }

  hasRoom(groupId: string, threadId: string | undefined): boolean {
    return this.rooms.has(roomKey(groupId, threadId))
  }

  recordRoom(entry: DeferredGroupUnreadEntry): void {
    const key = roomKey(entry.groupId, entry.threadId)
    const existing = this.rooms.get(key)
    if (existing && existing.views && entry.views && existing.views !== entry.views) {
      existing.views.dispose()
    }
    this.rooms.set(key, {
      ...entry,
      at: existing ? Math.max(existing.at, entry.at) : entry.at,
      readSince: entry.readSince ?? existing?.readSince,
      views: entry.views ?? existing?.views
    })
  }

  clearRoom(groupId: string, threadId: string | undefined): void {
    const key = roomKey(groupId, threadId)
    const existing = this.rooms.get(key)
    if (existing) {
      this.rooms.delete(key)
      existing.views?.dispose()
    }
  }

  clearGroup(groupId: string): void {
    const prefix = `${groupId}\0`
    for (const [key, entry] of this.rooms.entries()) {
      if (key.startsWith(prefix)) {
        this.rooms.delete(key)
        entry.views?.dispose()
      }
    }
  }

  parkIntent(replyOrder: number, entry: ParkedReplyUnread): void {
    const existing = this.parked.get(replyOrder)
    if (existing && existing.views && existing.views !== entry.views) {
      existing.views.dispose()
    }
    this.parked.set(replyOrder, entry)
  }

  takeParkedIntent(replyOrder: number): ParkedReplyUnread | undefined {
    const entry = this.parked.get(replyOrder)
    if (entry) {
      this.parked.delete(replyOrder)
    }
    return entry
  }

  flushRoomIfSettled(
    groups: DeferredUnreadGroupsContext,
    groupId: string,
    threadId: string | undefined,
    options: BotGroupReplyNotificationCheckOptions = {}
  ): boolean {
    const key = roomKey(groupId, threadId)
    const entry = this.rooms.get(key)
    if (!entry) {
      return false
    }
    const record = groups.db.botGroups.records.readBotGroupRecord(groupId)
    if (record === 'missing') {
      this.rooms.delete(key)
      entry.views?.dispose()
      return false
    }
    if (record === 'unreadable') {
      return false
    }
    const check = shouldMarkGroupUnreadOnReply(groups, record, threadId, {
      ...options,
      replyingBotId: options.replyingBotId ?? entry.botId
    })
    if (!check.shouldMarkUnread) {
      return false
    }
    this.rooms.delete(key)
    scheduleGroupRoomUnread({
      runtime: groups.runtime,
      groups,
      group: record,
      sessionId: entry.sessionId,
      at: entry.at,
      delayed: true,
      readSince: entry.readSince,
      views: entry.views
    })
    return true
  }

  disposeAll(): void {
    this.stopShutdown?.()
    this.stopShutdown = undefined
    for (const entry of this.rooms.values()) {
      entry.views?.dispose()
    }
    this.rooms.clear()
    for (const entry of this.parked.values()) {
      entry.views?.dispose()
    }
    this.parked.clear()
  }
}

export function recordDeferredGroupUnread(
  groups: Partial<Pick<BotGroupRuntime, 'deferredUnread'>>,
  entry: DeferredGroupUnreadEntry
): void {
  groups.deferredUnread?.recordRoom(entry)
}

export function flushDeferredGroupUnreadIfSettled(
  groups: DeferredUnreadGroupsContext & Partial<Pick<BotGroupRuntime, 'deferredUnread'>>,
  groupId: string,
  threadId: string | undefined,
  options: BotGroupReplyNotificationCheckOptions = {}
): boolean {
  return groups.deferredUnread?.flushRoomIfSettled(groups, groupId, threadId, options) ?? false
}

/** Delivers or retains deferred unread news when reply recovery settles a persisted reply intent. */
export function finalizeRecoveredGroupReplyUnread(
  groups: DeferredUnreadGroupsContext & Pick<BotGroupRuntime, 'deferredUnread'>,
  intent: BotGroupReplyIntent,
  settled: { wokenCount: number; hasReply: boolean },
  options: BotGroupReplyNotificationCheckOptions = {}
): boolean {
  const parked = groups.deferredUnread.takeParkedIntent(intent.reply)
  const record = groups.db.botGroups.records.readBotGroupRecord(intent.groupId)
  if (record === 'missing' || record === 'unreadable') {
    parked?.views?.dispose()
    return false
  }
  const check = shouldMarkGroupUnreadOnReply(groups, record, intent.threadId, {
    ...options,
    excludeSessionId: intent.sessionId,
    replyingBotId: parked?.botId,
    wokenCount: settled.wokenCount
  })
  // In progress mode without parked deferred state, reserveLiveReply already handled unread directly.
  if (check.effectiveMode !== 'final-completion' && !parked) {
    return false
  }
  if (settled.hasReply) {
    groups.deferredUnread.recordRoom({
      groupId: intent.groupId,
      threadId: intent.threadId,
      folderWorkspaceId: record.folderWorkspaceId,
      at: intent.endedAt,
      sessionId: intent.sessionId,
      botId: parked?.botId,
      readSince: parked?.readSince,
      views: parked?.views
    })
  } else {
    parked?.views?.dispose()
  }
  return groups.deferredUnread.flushRoomIfSettled(groups, intent.groupId, intent.threadId, {
    ...options,
    excludeSessionId: intent.sessionId,
    replyingBotId: parked?.botId,
    wokenCount: settled.wokenCount
  })
}
