import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison as norm } from '../../../../shared/file-access/cross-platform-path'
import type { CodexStateThreadInfo } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references'
import { codexRolloutThreadId } from './codex-rollout-names'
import {
  freedBytesOf,
  readName,
  unlinkVerifiedRolloutNames,
  type NameState
} from './codex-rollout-name-states'
import {
  isPathSafeOutsideProtectedRoots,
  safeRealpathOutsideWsl,
  type ProtectedRoot
} from './codex-rollout-protected-roots'
import type { RolloutUnlinkBlock, RolloutWaitKey } from './codex-rollout-unlink-guard'
import type { CodexRolloutDeleteKeptCounts } from './codex-rollout-workspace-references'
import type { CodexWriterLockSession } from './codex-rollout-writer-lock'
import {
  recordCodexReconciliationIssue,
  rolloutPathWithZstTwin,
  vetSpawnedChildDescendants,
  type DbGroup,
  type GroupInspectOutcome,
  type HomeStateDbStatus,
  type RolloutDeleteTotals,
  type TrackedChildFile
} from './codex-rollout-reconcile-checks'
import type {
  CodexRolloutStateReconciler,
  ReconcileBeforeUnlinkArgs
} from './codex-rollout-state-reconciliation'

/** Groups real rollout entries by owning state_*.sqlite store, store home first. */
export async function groupDbEntries(
  found: readonly NameState[],
  statusOf: (h: string) => Promise<HomeStateDbStatus>
): Promise<{ ok: true; groups: DbGroup[] } | { ok: false; error: string }> {
  const realEntries = found.filter((s) => s.isHardLink && !s.name.isLegacyCopy)
  const byDb = new Map<string, DbGroup>()
  for (const [homePath, st] of await Promise.all(
    [...new Set(realEntries.map((s) => s.name.home))].map(
      async (h) => [h, await statusOf(h)] as const
    )
  )) {
    if (st.kind === 'unreadable') {
      return { ok: false, error: st.error }
    }
    if (st.kind === 'present') {
      const entries = realEntries.filter((s) => s.name.home === homePath)
      const g = byDb.get(st.sqliteKey)
      if (g) {
        g.entries.push(...entries)
        g.homes.push({ homePath, isStore: st.isStore })
      } else {
        byDb.set(st.sqliteKey, {
          dbDir: st.dbDir,
          stateDbPath: st.stateDbPath,
          homes: [{ homePath, isStore: st.isStore }],
          entries
        })
      }
    }
  }
  const groups = [...byDb.values()]
  groups.forEach((g) => g.homes.sort((a, b) => Number(b.isStore) - Number(a.isStore)))
  return { ok: true, groups }
}

const blocked = (
  block: 'protected' | 'spawnedChild' | RolloutUnlinkBlock
): GroupInspectOutcome => ({
  kind: 'blocked',
  block
})

/** Inspects one state_*.sqlite group for rollout_path, spawned descendants, and archived siblings. */
export async function inspectReconcileDbGroup(args: {
  group: DbGroup
  sessionId: string
  isReverted: boolean
  protectedRoots: readonly ProtectedRoot[]
  readInfo: (dbPath: string, threadId: string) => Promise<CodexStateThreadInfo>
  archivedOf: (h: string) => Promise<readonly string[] | 'blocked' | null>
  isPendingTargetThread?: (id: string) => boolean
  shouldDeletePath?: (p: string) => Promise<boolean>
  prepareChildren?: (ids: readonly string[]) => Promise<void>
  isChildOpen?: (id: string) => Promise<boolean>
  isChildReferenced?: (id: string) => Promise<boolean>
}): Promise<GroupInspectOutcome> {
  const info = await args.readInfo(args.group.stateDbPath, args.sessionId)
  if (!info.ok) {
    return { kind: 'unreadable', error: info.error }
  }
  const entryReals = await Promise.all(
    args.group.entries.map((e) => safeRealpathOutsideWsl(e.path))
  )
  if (entryReals.some((r) => r.kind === 'blocked')) {
    return blocked('protected')
  }
  const groupRealPaths = new Set(
    entryReals.filter((r) => r.kind === 'ok').map((r) => norm(r.realPath))
  )
  if (info.rolloutPath) {
    const checks = await Promise.all(
      rolloutPathWithZstTwin(info.rolloutPath).map((p) =>
        isPathSafeOutsideProtectedRoots(p, args.protectedRoots)
      )
    )
    if (checks.some((c) => !c.safe)) {
      return blocked('protected')
    }
    const inGroup = (c: { realPath: string | null }) =>
      Boolean(c.realPath && groupRealPaths.has(norm(c.realPath)))
    if (args.isReverted) {
      return checks.some(inGroup) ? blocked('protected') : { kind: 'ok', tracked: [], childIds: [] }
    }
    if (checks.some((c) => c.exists && !inGroup(c))) {
      return blocked('protected')
    }
  } else if (args.isReverted) {
    return { kind: 'ok', tracked: [], childIds: [] }
  }
  let tracked: TrackedChildFile[] = []
  let childIds: string[] = []
  if (info.children.length > 0) {
    const childIdsToPrepare = [
      ...new Set(info.children.map((c) => c.id).filter((id) => !args.isPendingTargetThread?.(id)))
    ]
    if (childIdsToPrepare.length > 0 && args.prepareChildren) {
      await args.prepareChildren(childIdsToPrepare)
    }
    const vet = await vetSpawnedChildDescendants({ ...args, children: info.children })
    if (vet.kind !== 'ok') {
      return vet
    }
    tracked = vet.tracked
    childIds = vet.childIds
  }
  const siblings = await Promise.all(
    args.group.homes.map(async ({ homePath }) => {
      const names = await args.archivedOf(homePath)
      if (names === null || names === 'blocked') {
        return names === null ? ('unreadable' as const) : ('sibling' as const)
      }
      const resolved = await Promise.all(
        names
          .filter((n) => codexRolloutThreadId(n) === args.sessionId)
          .map((n) => safeRealpathOutsideWsl(join(homePath, 'archived_sessions', n)))
      )
      return resolved.some(
        (r) => r.kind === 'blocked' || (r.kind === 'ok' && !groupRealPaths.has(norm(r.realPath)))
      )
        ? ('sibling' as const)
        : ('ok' as const)
    })
  )
  return siblings.includes('unreadable')
    ? { kind: 'unreadable', error: 'Could not list archived_sessions.' }
    : siblings.includes('sibling')
      ? blocked('protected')
      : { kind: 'ok', tracked, childIds }
}

/** Reconciles Codex SQLite state when present, then unlinks any remaining verified rollout names. */
export async function reconcileAndUnlinkRollout(
  args: ReconcileBeforeUnlinkArgs & {
    filePath: string
    homes?: readonly string[]
    writerLocks?: CodexWriterLockSession
    references?: CodexRolloutHistoryReferences | null
    reconciler: CodexRolloutStateReconciler
    kept: CodexRolloutDeleteKeptCounts
    result: RolloutDeleteTotals
    deletedPaths: string[]
  }
): Promise<'deleted' | 'deletedUnreconciled' | 'kept' | { waitOn: RolloutWaitKey }> {
  const removed: NameState[] = []
  let childFreedBytes = 0
  let allRemovedByCli = false
  const record = (s: NameState) => (removed.push(s), args.deletedPaths.push(s.path))
  let outcome:
    | 'ok'
    | 'changedMidCheck'
    | 'openInCodex'
    | 'protected'
    | 'spawnedChild'
    | RolloutUnlinkBlock = 'ok'
  try {
    const { references: refs, writerLocks, homes } = args
    const prepareChildren =
      args.prepareChildren ??
      (writerLocks && homes
        ? (ids: readonly string[]) => writerLocks.prepare(homes, ids, args.signal)
        : undefined)
    const isChildOpen =
      args.isChildOpen ??
      (writerLocks && homes
        ? (id: string) => writerLocks.isOpen(homes, id, args.signal)
        : undefined)
    const isChildReferenced =
      args.isChildReferenced ??
      (refs
        ? async (id: string) =>
            (await refs.isReferenced(id)) || Boolean(await refs.hasAttachedChild?.(id))
        : undefined)
    const rec = await args.reconciler.reconcileBeforeUnlink({
      ...args,
      prepareChildren,
      isChildOpen,
      isChildReferenced
    })
    let toUnlink: readonly NameState[] = args.found
    let reconciledContents: Set<string> | undefined
    if (rec.outcome !== 'no-state-db' && rec.attemptedCli) {
      const remaining: NameState[] = []
      reconciledContents = new Set<string>()
      for (const [s, live] of await Promise.all(
        args.found.map(async (s) => [s, (await readName(s.name)) !== null] as const)
      )) {
        if (live) {
          remaining.push(s)
        } else {
          record(s)
          if (s.isHardLink && s.content) {
            reconciledContents.add(s.content)
          }
        }
      }
      if (rec.trackedChildren?.length) {
        const byContent = new Map<string, { size: number; nlink: bigint; count: number }>()
        for (const c of await Promise.all(
          rec.trackedChildren.map((c) =>
            lstat(c.path).then(
              () => null,
              (e: unknown) => (isDefinitiveAbsence(e) ? c : null)
            )
          )
        )) {
          if (c) {
            args.deletedPaths.push(c.path)
            const entry = byContent.get(c.content) ?? { size: c.size, nlink: c.nlink, count: 0 }
            entry.count += 1
            byContent.set(c.content, entry)
          }
        }
        for (const e of byContent.values()) {
          if (BigInt(e.count) >= e.nlink) {
            childFreedBytes += e.size
          }
        }
      }
      toUnlink = remaining
      allRemovedByCli = remaining.length === 0 && removed.length > 0
    }
    if (rec.outcome === 'blocked') {
      outcome = rec.block
    } else if (rec.outcome === 'skipped' || rec.outcome === 'failed') {
      if (rec.outcome === 'skipped') {
        args.kept.codexReconciliationSkipped += 1
      } else {
        console.warn(
          '[workspace-cleanup] Codex reconciliation failed:',
          args.filePath,
          rec.reason,
          rec.error
        )
        args.result.failed += 1
      }
      args.result.codexReconciliation = recordCodexReconciliationIssue(
        args.result.codexReconciliation,
        rec.outcome,
        rec.reason
      )
      return 'kept'
    } else if (toUnlink.length > 0) {
      outcome = (
        await unlinkVerifiedRolloutNames({
          ...args,
          found: toUnlink,
          reconciledContents,
          onRemoved: record
        })
      ).outcome
    }
  } finally {
    args.result.freedBytes += freedBytesOf(removed) + childFreedBytes
  }
  if (typeof outcome === 'object') {
    return outcome
  }
  if (outcome !== 'ok' && outcome !== 'protected') {
    if (allRemovedByCli) {
      return 'deletedUnreconciled'
    }
    args.kept[outcome] += 1
    return 'kept'
  }
  args.kept.protectedRoot += Number(removed.length === 0 && outcome === 'protected')
  return removed.length === 0 ? 'kept' : 'deleted'
}
