import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { ChatHistoryCleanupAgentTotals } from '../../../telemetry/deleted-chats-telemetry'
import { isLocalBotHomeDirectory, resolveChatHistoryBotsRoot } from './deleted-bot-home-paths'
import type { ListedFolders } from './deleted-workspace-folders'
import { listedCatalogRevision } from './listed-catalog-revision'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult,
  type GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'

export type NativeChatSweepClassification =
  | { kind: 'candidate'; path: string }
  | { kind: 'folderCandidate'; workspaceId: string; removedAt: number }
  | { kind: 'outOfScope' }
  | { kind: 'activeOrOpen' }
  | { kind: 'idleGrace' }

/** Classifies a native chat for workspace-deletion cleanup without touching the filesystem. */
export function classifyNativeChatForSweep(
  record: AgentSessionRecord,
  now: number,
  botsRoots?: string | readonly string[] | null,
  folderTombstones?: ReadonlyMap<string, number>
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
  } else if (location.workspaceKind === 'folder') {
    const launchDirectory = record.launchDirectory
    if (
      !isFloatingWorkspaceId(location.workspaceId) &&
      launchDirectory &&
      isLocalBotHomeDirectory(launchDirectory, botsRoots)
    ) {
      path = launchDirectory
    } else {
      const removedAt = folderTombstones?.get(location.workspaceId)
      if (removedAt === undefined) {
        return { kind: 'outOfScope' }
      }
      if (!agentSessionLeaseIsReleased(record.lease)) {
        return { kind: 'activeOrOpen' }
      }
      const lastUsedAt = agentSessionRecordLastUsedAt(record)
      if (now - lastUsedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS || lastUsedAt > removedAt) {
        return { kind: 'idleGrace' }
      }
      return { kind: 'folderCandidate', workspaceId: location.workspaceId, removedAt }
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

function readListedWorkspaceIds(store: RuntimeStore): Set<string> {
  const ids = new Set<string>()
  for (const fw of store.getFolderWorkspaces?.() ?? []) {
    ids.add(fw.id)
    ids.add(folderWorkspaceKey(fw.id))
  }
  for (const id of Object.keys(store.getAllWorktreeMeta())) {
    ids.add(id)
  }
  for (const id of Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))) {
    ids.add(id)
  }
  return ids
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

/**
 * Only an installed chat host has reconciled every lease since launch and knows which chats are
 * open; without one, every saved lease reads unreconciled and nothing could be proven at rest.
 */
export function listHostNativeChats(): AgentSessionRecord[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  return store && !store.readOnly ? store.listRecords() : []
}

/**
 * Each chat is deleted in its conversation lane, so no open or start can race it. `shouldForget`
 * runs before the lane and again there after any conversion of the chat, right before the store
 * re-checks it is at rest. Newest first: a /clear continuation goes before the chat it came from.
 */
export async function forgetHostNativeChats(
  chats: readonly AgentSessionRecord[],
  shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
): Promise<ChatHistorySweepResult> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  for (const chat of [...chats].sort((left, right) => right.createdAt - left.createdAt)) {
    if (!(await shouldForget(chat))) {
      continue
    }
    const host = getStructuredAgentSessionHost()
    if (!host || host.deps.store.readOnly) {
      return result
    }
    const { sessionId, location, provider } = chat
    let forgotten: boolean | 'uncopied' = false
    try {
      forgotten = await host.serialize(sessionId, async () => {
        // Any history read opens the conversation, so an open one may be on screen. A worker that
        // still owes a dispatch is settled through its record, so it stays until that is done.
        if (host.hasSession(sessionId) || host.deps.hasOpenDispatch?.(chat)) {
          return false
        }
        const tabShown = host.isSessionTabVisible(sessionId)
        const deleted = await host.deps.store.forgetIdleChat(
          { sessionId, location, idleBefore: Date.now() - WORKSPACE_CLEANUP_RULE_GRACE_MS },
          () => shouldForget(chat)
        )
        if (deleted === true && tabShown) {
          await closeForgottenChatTab(host, sessionId)
        }
        if (deleted === true) {
          // Status readers retain rows; a usage-limit stop would stay on the worker's parent chat.
          host.mutations.removeStatus([{ sessionId, agent: provider }])
          await host.deleteSessionCheckpoints?.(sessionId)?.catch(() => {})
        }
        return deleted
      })
    } catch (error) {
      console.warn('[workspace-cleanup] Deleting a chat of a deleted workspace failed', error)
      result.failed += 1
    }
    result.deleted += forgotten === true ? 1 : 0
    if (forgotten === 'uncopied') {
      ;(result.skipped ??= []).push(sessionId)
    }
  }
  return result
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
  tombstoneKeys?: ReadonlyMap<string, number>
  extraTombstoneKeys?: ReadonlyMap<string, number>
  folderTombstones?: ReadonlyMap<string, number>
  listNativeChats?: () => readonly AgentSessionRecord[]
  forgetNativeChats?: (
    chats: AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  isOrcaChatsEnabled?: () => boolean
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
  const folderCandidates: { chat: AgentSessionRecord; workspaceId: string; removedAt: number }[] =
    []
  const botsRoot = resolveChatHistoryBotsRoot(input.botsRoot)
  const botPaths = botsRoot ? [...input.botsRootPaths, botsRoot] : input.botsRootPaths
  for (const record of listNativeChats()) {
    const classified = classifyNativeChatForSweep(
      record,
      input.now,
      botPaths,
      input.folderTombstones
    )
    if (classified.kind === 'folderCandidate' && !botsRoot && input.botsRootPaths.length === 0) {
      totals.kept += 1
      continue
    }
    if (classified.kind === 'candidate') {
      candidates.push({ path: classified.path, chat: record })
    } else if (classified.kind === 'folderCandidate') {
      folderCandidates.push({
        chat: record,
        workspaceId: classified.workspaceId,
        removedAt: classified.removedAt
      })
    } else if (classified.kind === 'outOfScope') {
      outOfScope += 1
    } else {
      totals.kept += 1
      nativeKept[classified.kind] += 1
    }
  }
  let cachedListed: { revision: number | null; ids: Set<string> } | null = null
  const isListedId = (workspaceId: string): boolean => {
    const revision = listedCatalogRevision(input.store)
    if (!cachedListed || revision === null || cachedListed.revision !== revision) {
      cachedListed = { revision, ids: readListedWorkspaceIds(input.store) }
    }
    return cachedListed.ids.has(workspaceId)
  }

  const result = await sweepGoneWorkspaceFolderGroups(
    {
      store: input.store,
      signal: input.signal,
      listed: input.listed,
      parentIds: input.parentIds,
      botsRoot: input.botsRoot,
      tombstoneKeys: input.tombstoneKeys,
      extraTombstoneKeys: input.extraTombstoneKeys,
      now: input.now,
      isEnabled: isOrcaChatsEnabled,
      kept: groupKept,
      onKept: () => {
        totals.kept += 1
      }
    },
    candidates,
    async (key, chats, stillGone) => {
      const removedAt = input.tombstoneKeys?.get(key)
      const eligible =
        removedAt === undefined
          ? chats
          : chats.filter((chat) => {
              if (agentSessionRecordLastUsedAt(chat) > removedAt) {
                nativeKept.idleGrace += 1
                totals.kept += 1
                return false
              }
              return true
            })
      if (eligible.length === 0) {
        return { deleted: 0, failed: 0, freedBytes: 0 }
      }
      const removed = await forgetNativeChats(eligible, async (chat) => {
        if (!(await stillGone())) {
          return false
        }
        const folderRemovedAt = input.folderTombstones?.get(chat.location.workspaceId)
        if (
          folderRemovedAt !== undefined &&
          (isListedId(chat.location.workspaceId) ||
            agentSessionRecordLastUsedAt(chat) > folderRemovedAt)
        ) {
          return false
        }
        if (removedAt !== undefined && agentSessionRecordLastUsedAt(chat) > removedAt) {
          return false
        }
        return true
      })
      const skipped = removed.skipped?.length ?? 0
      const otherKept = Math.max(0, eligible.length - removed.deleted - removed.failed - skipped)
      nativeKept.uncopied += skipped
      nativeKept.activeOrOpen += otherKept
      totals.kept += skipped + otherKept
      return removed
    }
  )
  if (folderCandidates.length > 0 && !input.signal?.aborted) {
    const unlisted: AgentSessionRecord[] = []
    const removedAtBySession = new Map<string, number>()
    for (const item of folderCandidates) {
      if (isListedId(item.workspaceId)) {
        groupKept.listedClaim += 1
        totals.kept += 1
        continue
      }
      unlisted.push(item.chat)
      removedAtBySession.set(item.chat.sessionId, item.removedAt)
    }
    if (unlisted.length > 0) {
      const removed = await forgetNativeChats(unlisted, async (chat) => {
        const removedAt = removedAtBySession.get(chat.sessionId)
        return (
          !input.signal?.aborted &&
          isOrcaChatsEnabled() &&
          !isListedId(chat.location.workspaceId) &&
          (removedAt === undefined || agentSessionRecordLastUsedAt(chat) <= removedAt)
        )
      })
      const skipped = removed.skipped?.length ?? 0
      const otherKept = Math.max(0, unlisted.length - removed.deleted - removed.failed - skipped)
      nativeKept.uncopied += skipped
      nativeKept.activeOrOpen += otherKept
      totals.kept += skipped + otherKept
      result.deleted += removed.deleted
      result.failed += removed.failed
      result.freedBytes += removed.freedBytes
      for (const sessionId of removed.skipped ?? []) {
        ;(result.skipped ??= []).push(sessionId)
      }
    }
  }
  totals.deleted += result.deleted
  totals.bytes += result.freedBytes
  totals.failed += result.failed
  return { result, totals, outOfScope, groupKept, nativeKept }
}
