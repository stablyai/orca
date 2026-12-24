import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { WorkspaceCleanupCodexReconciliationSummary } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { ChatHistoryCleanupAgentTotals } from '../../../telemetry/deleted-chats-telemetry'
import { mergeCodexReconciliationSummaries } from '../../../codex/history/cleanup/codex-rollout-state-reconciliation'
import {
  createFolderSiblingNames,
  goneFolderKey,
  goneFolderOf,
  isStillGone,
  listedCatalogFingerprint,
  listedLinksUnchanged,
  readListedFolders,
  readWorkspaceParents,
  type GoneFolder,
  type ListedFolders
} from './deleted-workspace-folders'
import { listedCatalogRevision } from './listed-catalog-revision'

export type ChatHistorySweepResult = {
  deleted: number
  alreadyAbsent?: number
  failed: number
  freedBytes: number
  /** Per-agent breakdown when a sweep handles multiple transcript agents in one pass. */
  byAgent?: Partial<Record<'claude' | 'codex', ChatHistoryCleanupAgentTotals>>
  /** Chats left for a later try: an older Orca's copy of each is still being converted. */
  skipped?: string[]
  /** Present when Codex SQLite state reconciliation was skipped or failed for one or more rollouts. */
  codexReconciliation?: WorkspaceCleanupCodexReconciliationSummary
  /** Last finished folder key when a pass stopped on budget; omitted once the pass reaches the end. */
  resumeAfter?: string
}

export type GoneFolderGroupKeptCounts = {
  stillExists: number
  notInParent: number
  listedClaim: number
  stillAllowedFalse: number
}

export type GoneFolderSweepScope<T = unknown> = {
  store: RuntimeStore
  signal?: AbortSignal
  /** Read before each deletion: the user may turn the setting off while a long scan runs. */
  isEnabled: () => boolean
  /** Complete: an incomplete read can't prove any folder unclaimed. */
  listed: ListedFolders
  parentIds: Set<string>
  botsRoot?: string | null
  kept?: GoneFolderGroupKeptCounts
  onKept?: (chat: T, reason: keyof GoneFolderGroupKeptCounts) => void
  resumeAfter?: string
  budgetEndsAt?: number
}

export async function groupChatsByGoneFolder<T>(
  scope: Pick<GoneFolderSweepScope<T>, 'signal' | 'listed' | 'parentIds' | 'kept' | 'onKept'>,
  chats: readonly { path: string; chat: T }[]
): Promise<Map<string, { folder: GoneFolder; chats: T[] }>> {
  const goneByPath = new Map<string, Promise<GoneFolder | null>>()
  const byFolder = new Map<string, { folder: GoneFolder; chats: T[] }>()
  for (const { path, chat } of chats) {
    if (scope.signal?.aborted) {
      return new Map()
    }
    let pending = goneByPath.get(path)
    if (!pending) {
      pending = goneFolderOf(path)
      goneByPath.set(path, pending)
    }
    const folder = await pending
    // Deleted means: the first missing folder sits directly in an Orca workspace parent, and Orca no
    // longer lists it or anything inside it. A missing parent (unmounted volume) never qualifies.
    if (!folder) {
      if (scope.kept) {
        scope.kept.stillExists += 1
      }
      scope.onKept?.(chat, 'stillExists')
      continue
    }
    if (!scope.parentIds.has(folder.ancestorId)) {
      if (scope.kept) {
        scope.kept.notInParent += 1
      }
      scope.onKept?.(chat, 'notInParent')
      continue
    }
    const key = goneFolderKey(folder)
    if (scope.listed.claims.has(key)) {
      if (scope.kept) {
        scope.kept.listedClaim += 1
      }
      scope.onKept?.(chat, 'listedClaim')
      continue
    }
    const group = byFolder.get(key) ?? { folder, chats: [] }
    group.chats.push(chat)
    byFolder.set(key, group)
  }
  return byFolder
}

/** Removes each group after checking the folder and catalog again, including before each chat. */
export async function sweepGoneWorkspaceFolderGroups<T>(
  scope: GoneFolderSweepScope<T>,
  chats: readonly { path: string; chat: T }[],
  remove: (
    folderKey: string,
    chats: T[],
    stillGone: () => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>,
  onGroupsReady?: (groups: readonly T[][]) => Promise<void> | void
): Promise<ChatHistorySweepResult> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const byFolder = await groupChatsByGoneFolder(scope, chats)

  // Re-read Orca's rows after each folder was seen gone, but stat them again only when they changed.
  type CurrentRows = {
    fingerprint: string
    revision: number | null
    listed: ListedFolders
    parentIds: Set<string>
  }
  let current: CurrentRows | null = null
  const siblings = createFolderSiblingNames()
  const readCurrent = async (): Promise<CurrentRows> => {
    // Read first: a write while the fingerprint is built bumps it, so the next check rebuilds.
    const revision = listedCatalogRevision(scope.store)
    const fingerprint =
      current && revision !== null && current.revision === revision
        ? current.fingerprint
        : listedCatalogFingerprint(scope.store, scope.botsRoot)
    // Claims also follow symlinks, which can be retargeted without any catalog change.
    if (
      current?.fingerprint === fingerprint &&
      (await listedLinksUnchanged(current.listed, scope.signal))
    ) {
      current.revision = revision
      return current
    }
    const listedNow = await readListedFolders(scope.store, scope.signal, scope.botsRoot)
    const parentsNow = await readWorkspaceParents(
      scope.store,
      listedNow,
      scope.signal,
      scope.botsRoot
    )
    current = { fingerprint, revision, listed: listedNow, parentIds: parentsNow.ids }
    return current
  }
  // A workspace archived or renamed during the scan or earlier deletions keeps its row, and that
  // row protects its chats; claims don't depend on whether the row's folder exists right now.
  const isUnclaimed = async (key: string, folder: GoneFolder): Promise<boolean> => {
    const now = await readCurrent()
    return (
      now.listed.complete && !now.listed.claims.has(key) && now.parentIds.has(folder.ancestorId)
    )
  }
  // The folder itself last: a catalog re-read can take a while, and the folder may come back meanwhile.
  const stillGone = async (key: string, folder: GoneFolder): Promise<boolean> =>
    !scope.signal?.aborted &&
    scope.isEnabled() &&
    (await isUnclaimed(key, folder)) &&
    (await isStillGone(folder, siblings)) &&
    !scope.signal?.aborted
  const pendingGroups = [...byFolder.entries()]
    .filter(([key]) => scope.resumeAfter === undefined || key > scope.resumeAfter)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  if (pendingGroups.length > 0 && !scope.signal?.aborted) {
    await onGroupsReady?.(pendingGroups.map(([, group]) => group.chats))
  }
  let processedGroups = 0
  let lastFinishedKey: string | undefined
  for (const [key, { folder, chats: group }] of pendingGroups) {
    if (scope.signal?.aborted) {
      return result
    }
    if (
      processedGroups > 0 &&
      scope.budgetEndsAt !== undefined &&
      performance.now() >= scope.budgetEndsAt
    ) {
      result.resumeAfter = lastFinishedKey
      return result
    }
    if (!(await stillGone(key, folder))) {
      if (scope.kept) {
        scope.kept.stillAllowedFalse += group.length
      }
      for (const chat of group) {
        scope.onKept?.(chat, 'stillAllowedFalse')
      }
      processedGroups += 1
      lastFinishedKey = key
      continue
    }
    const removed = await remove(key, group, () => stillGone(key, folder))
    result.deleted += removed.deleted
    if (removed.alreadyAbsent) {
      result.alreadyAbsent = (result.alreadyAbsent ?? 0) + removed.alreadyAbsent
    }
    result.failed += removed.failed
    result.freedBytes += removed.freedBytes
    if (removed.codexReconciliation) {
      result.codexReconciliation = mergeCodexReconciliationSummaries(
        result.codexReconciliation,
        removed.codexReconciliation
      )
    }
    for (const sessionId of removed.skipped ?? []) {
      ;(result.skipped ??= []).push(sessionId)
    }
    processedGroups += 1
    lastFinishedKey = key
  }
  return result
}
