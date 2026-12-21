import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { JournalIndeterminateWriteError } from '../../../native-chat/agent-session-journal/journal-sql-owner-worker'
import { forgetHostChatFiles } from '../../../native-chat/chat-files/chat-file-cleanup'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { ChatHistoryCleanupAgentTotals } from '../../../telemetry/deleted-chats-telemetry'
import { isLocalBotHomeDirectory } from './deleted-bot-home-paths'
import type { ListedFolders } from './deleted-workspace-folders'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult,
  type GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'

export type NativeChatSweepClassification =
  | { kind: 'candidate'; path: string }
  | { kind: 'outOfScope' }
  | { kind: 'activeOrOpen' }
  | { kind: 'idleGrace' }

/** Classifies a native chat for workspace-deletion cleanup without touching the filesystem. */
export function classifyNativeChatForSweep(
  record: AgentSessionRecord,
  now: number,
  botsRoots?: string | readonly string[] | null
): NativeChatSweepClassification {
  const { location } = record
  if (
    normalizeExecutionHostId(location.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro !== null
  ) {
    return { kind: 'outOfScope' }
  }
  let path: string | undefined
  if (location.workspaceKind === 'git-worktree') {
    const worktreePath = splitWorktreeId(location.workspaceId)?.worktreePath
    if (worktreePath && !parseWslUncPath(worktreePath)) {
      path = worktreePath
    }
  } else if (location.workspaceKind === 'folder' && !isFloatingWorkspaceId(location.workspaceId)) {
    const launchDirectory = record.launchDirectory
    if (launchDirectory && isLocalBotHomeDirectory(launchDirectory, botsRoots)) {
      path = launchDirectory
    }
  }
  if (!path) {
    return { kind: 'outOfScope' }
  }
  if (!agentSessionLeaseIsReleased(record.lease)) {
    return { kind: 'activeOrOpen' }
  }
  if (now - agentSessionRecordLastUsedAt(record) < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
    return { kind: 'idleGrace' }
  }
  return { kind: 'candidate', path }
}

/**
 * The workspace folder of a chat this host ran natively in a git worktree or bot home and nothing
 * holds now. A chat's location never moves, so its workspace is where all its history belongs.
 */
export function nativeChatWorkspaceFolder(
  record: AgentSessionRecord,
  now: number,
  botsRoots?: string | readonly string[] | null
): string | null {
  const classified = classifyNativeChatForSweep(record, now, botsRoots)
  return classified.kind === 'candidate' ? classified.path : null
}

export function nativeWorkspaceChats(
  records: readonly AgentSessionRecord[],
  now: number,
  botsRootPaths: readonly string[]
): { path: string; chat: AgentSessionRecord }[] {
  return records.flatMap((record) => {
    const path = nativeChatWorkspaceFolder(record, now, botsRootPaths)
    return path ? [{ path, chat: record }] : []
  })
}

/**
 * Only an installed chat host has reconciled every lease since launch and knows which chats are
 * open; without one, every saved lease reads unreconciled and nothing could be proven at rest.
 */
export function listHostNativeChats(): AgentSessionRecord[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  return store && !store.readOnly ? store.listRecords() : []
}

export type OrcaChatDeletionObserver = {
  started: (sessionId: string) => void
  settled: (sessionId: string, deleted: boolean | null) => void
}

/**
 * Each chat is deleted in its conversation lane, so no open or start can race it. `shouldForget`
 * runs before the lane and again there after any conversion of the chat, right before the store
 * re-checks it is at rest. Newest first: a /clear continuation goes before the chat it came from.
 */
export async function forgetHostNativeChats(
  chats: readonly AgentSessionRecord[],
  shouldForget: (chat: AgentSessionRecord) => Promise<boolean>,
  observer?: OrcaChatDeletionObserver
): Promise<ChatHistorySweepResult> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  // Read while every record exists; the chats' work settles once, after their commits land.
  const settle = getStructuredAgentSessionHost()?.deps.onChatsEnding?.(
    chats.map((chat) => chat.sessionId),
    'forgotten'
  )
  const removed: string[] = []
  try {
    await forgetEach(chats, shouldForget, result, removed, observer)
  } finally {
    await settle?.(removed)
  }
  return result
}

async function forgetEach(
  chats: readonly AgentSessionRecord[],
  shouldForget: (chat: AgentSessionRecord) => Promise<boolean>,
  result: ChatHistorySweepResult,
  removed: string[],
  observer?: OrcaChatDeletionObserver
): Promise<void> {
  for (const chat of [...chats].sort((left, right) => right.createdAt - left.createdAt)) {
    if (!(await shouldForget(chat))) {
      continue
    }
    const host = getStructuredAgentSessionHost()
    if (!host || host.deps.store.readOnly) {
      return
    }
    const { sessionId, location, provider } = chat
    let forgotten: boolean | 'uncopied' = false
    let committed = false
    try {
      forgotten = await host.serialize(sessionId, async () => {
        // Any history read opens the conversation, so an open one may be on screen. A worker that
        // still owes a dispatch is settled through its record, so it stays until that is done.
        if (host.hasSession(sessionId) || host.deps.hasOpenDispatch?.(chat)) {
          return false
        }
        const tabShown = host.isSessionTabVisible(sessionId)
        let deleted: boolean | 'uncopied'
        try {
          deleted = await host.deps.store.forgetIdleChat(
            { sessionId, location, idleBefore: Date.now() - WORKSPACE_CLEANUP_RULE_GRACE_MS },
            () => shouldForget(chat),
            observer ? () => observer.started(sessionId) : undefined
          )
        } catch (error) {
          observer?.settled(
            sessionId,
            error instanceof JournalIndeterminateWriteError ? null : false
          )
          throw error
        }
        if (deleted === true) {
          // Landed: the chat counts as removed even if the cleanup below throws.
          committed = true
          result.deleted += 1
          removed.push(sessionId)
        }
        observer?.settled(sessionId, deleted === true)
        if (deleted === true && tabShown) {
          await closeForgottenChatTab(host, sessionId)
        }
        if (deleted === true) {
          // Status readers retain rows; a usage-limit stop would stay on the worker's parent chat.
          host.mutations.removeStatus([{ sessionId, agent: provider }])
          await forgetHostChatFiles(host, chat).catch(() => {})
        }
        return deleted
      })
    } catch (error) {
      if (committed) {
        console.warn('[workspace-cleanup] Cleaning up after deleting a chat failed', error)
      } else {
        console.warn('[workspace-cleanup] Deleting a chat of a deleted workspace failed', error)
        result.failed += 1
      }
    }
    if (forgotten === 'uncopied') {
      ;(result.skipped ??= []).push(sessionId)
    }
  }
}

/** A shown tab was seeded into status lists: close it the usual way so its sink rows go too. */
async function closeForgottenChatTab(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string
): Promise<void> {
  await host.setSessionTabVisibility(sessionId, false).catch((error: unknown) => {
    console.warn('[workspace-cleanup] Closing a deleted chat tab failed', error)
  })
}

/** Runs the native-chat pass and records per-reason kept and out-of-scope counts for telemetry. */
export async function sweepNativeChatsWithTelemetry(input: {
  store: RuntimeStore
  now: number
  signal?: AbortSignal
  listed: ListedFolders
  parentIds: Set<string>
  botsRoot?: string | null
  botsRootPaths: readonly string[]
  listNativeChats?: () => readonly AgentSessionRecord[]
  forgetNativeChats?: (
    chats: AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  isOrcaChatsEnabled?: () => boolean
  nativeBudgetEndsAt?: number
}): Promise<{
  result: ChatHistorySweepResult
  totals: ChatHistoryCleanupAgentTotals
  outOfScope: number
  groupKept: GoneFolderGroupKeptCounts
  nativeKept: { idleGrace: number; activeOrOpen: number; uncopied: number }
}> {
  const totals: ChatHistoryCleanupAgentTotals = { deleted: 0, bytes: 0, kept: 0, failed: 0 }
  const groupKept: GoneFolderGroupKeptCounts = {
    stillExists: 0,
    notInParent: 0,
    listedClaim: 0,
    stillAllowedFalse: 0
  }
  const nativeKept = { idleGrace: 0, activeOrOpen: 0, uncopied: 0 }
  let outOfScope = 0
  const { listNativeChats, forgetNativeChats, isOrcaChatsEnabled } = input
  if (!listNativeChats || !forgetNativeChats || !isOrcaChatsEnabled?.()) {
    return {
      result: { deleted: 0, failed: 0, freedBytes: 0 },
      totals,
      outOfScope,
      groupKept,
      nativeKept
    }
  }
  const candidates: { path: string; chat: AgentSessionRecord }[] = []
  for (const record of listNativeChats()) {
    const classified = classifyNativeChatForSweep(record, input.now, input.botsRootPaths)
    if (classified.kind === 'candidate') {
      candidates.push({ path: classified.path, chat: record })
    } else if (classified.kind === 'outOfScope') {
      outOfScope += 1
    } else {
      totals.kept += 1
      nativeKept[classified.kind] += 1
    }
  }
  const result = await sweepGoneWorkspaceFolderGroups(
    {
      store: input.store,
      signal: input.signal,
      listed: input.listed,
      parentIds: input.parentIds,
      botsRoot: input.botsRoot,
      isEnabled: isOrcaChatsEnabled,
      budgetEndsAt: input.nativeBudgetEndsAt,
      kept: groupKept,
      onKept: () => {
        totals.kept += 1
      }
    },
    candidates,
    async (_key, chats, stillGone) => {
      const removed = await forgetNativeChats(chats, stillGone)
      const skipped = removed.skipped?.length ?? 0
      const otherKept = Math.max(0, chats.length - removed.deleted - removed.failed - skipped)
      nativeKept.uncopied += skipped
      nativeKept.activeOrOpen += otherKept
      totals.kept += skipped + otherKept
      return removed
    }
  )
  totals.deleted += result.deleted
  totals.bytes += result.freedBytes
  totals.failed += result.failed
  return { result, totals, outOfScope, groupKept, nativeKept }
}
