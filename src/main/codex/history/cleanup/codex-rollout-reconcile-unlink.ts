import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison as norm } from '../../../../shared/file-access/cross-platform-path'
import type { CodexStateThreadInfo } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references-contract'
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
import type { RolloutWaitKey } from './codex-rollout-unlink-guard'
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
  CodexRolloutReconcileResult,
  CodexRolloutStateReconciler,
  ReconcileBeforeUnlinkArgs
} from './codex-rollout-state-reconciliation'

export const pathKey = (p: string): string => (process.platform === 'linux' ? p : norm(p))

/** Returns dev:ino filesystem identity, false if absent, or null on non-ENOENT error. */
export const fsIdentityKey = (p: string): Promise<string | false | null> =>
  lstat(p, { bigint: true }).then(
    (st) => (st.ino !== 0n ? `${st.dev}:${st.ino}` : pathKey(p)),
    (e: unknown) => (isDefinitiveAbsence(e) ? false : null)
  )

/** Groups real rollout entries by owning state_*.sqlite store, store home first. */
export async function groupDbEntries(
  found: readonly NameState[],
  statusOf: (h: string) => Promise<HomeStateDbStatus>
): Promise<{ ok: true; groups: DbGroup[] } | { ok: false; error: string }> {
  const realEntries = found.filter((s) => s.isHardLink && !s.name.isLegacyCopy)
  const byDb = new Map<string, DbGroup>()
  const uniqueHomes = [...new Set(realEntries.map((s) => s.name.home))]
  const resolved = await Promise.all(
    uniqueHomes.map(async (homePath) => {
      const st = await statusOf(homePath)
      const dbKey = st.kind === 'present' ? await fsIdentityKey(st.stateDbPath) : null
      return { homePath, st, dbKey }
    })
  )
  for (const { homePath, st, dbKey } of resolved) {
    if (st.kind === 'unreadable') {
      return { ok: false, error: st.error }
    }
    if (st.kind !== 'present' || dbKey === false) {
      continue
    }
    if (!dbKey) {
      return { ok: false, error: 'Could not stat state database.' }
    }
    const g = byDb.get(dbKey) ?? {
      sqliteKey: dbKey,
      dbDir: st.dbDir,
      stateDbPath: st.stateDbPath,
      homes: [],
      entries: []
    }
    g.entries.push(...realEntries.filter((s) => s.name.home === homePath))
    g.homes.push({ homePath, isStore: st.isStore })
    byDb.set(dbKey, g)
  }
  const groups = [...byDb.values()]
  groups.forEach((g) => g.homes.sort((a, b) => Number(b.isStore) - Number(a.isStore)))
  return { ok: true, groups }
}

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
    return { kind: 'blocked', block: 'protected' }
  }
  const groupReals = new Set(
    entryReals.filter((r) => r.kind === 'ok').map((r) => pathKey(r.realPath))
  )
  if (info.rolloutPath) {
    const checks = await Promise.all(
      rolloutPathWithZstTwin(info.rolloutPath).map((p) =>
        isPathSafeOutsideProtectedRoots(p, args.protectedRoots)
      )
    )
    const inGroup = (c: { realPath: string | null }) =>
      Boolean(c.realPath && groupReals.has(pathKey(c.realPath)))
    if (checks.some((c) => !c.safe)) {
      return { kind: 'blocked', block: 'protected' }
    }
    if (args.isReverted) {
      return checks.some(inGroup)
        ? { kind: 'blocked', block: 'protected' }
        : { kind: 'ok', tracked: [], children: [] }
    }
    if (checks.some((c) => c.exists && !inGroup(c))) {
      return { kind: 'blocked', block: 'protected' }
    }
  } else if (args.isReverted) {
    return { kind: 'ok', tracked: [], children: [] }
  }
  let tracked: TrackedChildFile[] = []
  let children: [string, string][] = []
  if (info.children.length > 0) {
    const toPrepare = [
      ...new Set(info.children.map((c) => c.id).filter((id) => !args.isPendingTargetThread?.(id)))
    ]
    if (toPrepare.length > 0 && args.prepareChildren) {
      await args.prepareChildren(toPrepare)
    }
    const vet = await vetSpawnedChildDescendants({ ...args, children: info.children })
    if (vet.kind !== 'ok') {
      return vet
    }
    ;({ tracked, children } = vet)
  }
  const siblings = await Promise.all(
    args.group.homes.map(async ({ homePath }) => {
      const names = await args.archivedOf(homePath)
      if (!names || names === 'blocked') {
        return !names ? 'unreadable' : 'sibling'
      }
      const resolved = await Promise.all(
        names
          .filter((n) => codexRolloutThreadId(n) === args.sessionId)
          .map((n) => safeRealpathOutsideWsl(join(homePath, 'archived_sessions', n)))
      )
      return resolved.some(
        (r) => r.kind === 'blocked' || (r.kind === 'ok' && !groupReals.has(pathKey(r.realPath)))
      )
        ? 'sibling'
        : 'ok'
    })
  )
  return siblings.includes('unreadable')
    ? { kind: 'unreadable', error: 'Could not list archived_sessions.' }
    : siblings.includes('sibling')
      ? { kind: 'blocked', block: 'protected' }
      : { kind: 'ok', tracked, children }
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
  let cliChildren: readonly TrackedChildFile[] | null = null
  let observedCli = false
  const record = (s: NameState) => (removed.push(s), args.deletedPaths.push(s.path))
  const observeCliRemovals = async (children?: readonly TrackedChildFile[]) => {
    if (observedCli) {
      return { remaining: args.found, reconciledContents: undefined }
    }
    observedCli = true
    const remaining: NameState[] = []
    const reconciledContents = new Set<string>()
    const liveStates = await Promise.all(
      args.found.map(async (s) => [s, await readName(s.name).then(Boolean, () => true)] as const)
    )
    for (const [s, live] of liveStates) {
      if (live) {
        remaining.push(s)
      } else {
        record(s)
        if (s.isHardLink && s.content) {
          reconciledContents.add(s.content)
        }
      }
    }
    const byContent = new Map<string, { size: number; nlink: bigint; count: number }>()
    for (const c of await Promise.all(
      (children ?? []).map((c) =>
        lstat(c.path).then(
          () => null,
          (e: unknown) => (isDefinitiveAbsence(e) ? c : null)
        )
      )
    )) {
      if (c) {
        args.deletedPaths.push(c.path)
        const e = byContent.get(c.content) ?? { size: c.size, nlink: c.nlink, count: 0 }
        byContent.set(c.content, { ...e, count: e.count + 1 })
      }
    }
    byContent.forEach((e) => (childFreedBytes += BigInt(e.count) >= e.nlink ? e.size : 0))
    allRemovedByCli = remaining.length === 0 && removed.length > 0
    return { remaining, reconciledContents }
  }
  let outcome: Extract<CodexRolloutReconcileResult, { outcome: 'blocked' }>['block'] | 'ok' = 'ok'
  try {
    const { references: refs, writerLocks: wl, homes } = args
    let rec
    try {
      rec = await args.reconciler.reconcileBeforeUnlink({
        ...args,
        prepareChildren:
          args.prepareChildren ??
          (wl && homes ? (ids) => wl.prepare(homes, ids, args.signal) : undefined),
        isChildOpen:
          args.isChildOpen ?? (wl && homes ? (id) => wl.isOpen(homes, id, args.signal) : undefined),
        isChildReferenced:
          args.isChildReferenced ??
          (refs
            ? async (id) =>
                (await refs.isReferenced(id)) || Boolean(await refs.hasAttachedChild?.(id))
            : undefined),
        onAttemptCli: (children) => (cliChildren = children)
      })
    } catch (error) {
      if (cliChildren !== null) {
        await observeCliRemovals(cliChildren)
      }
      throw error
    }
    const obs =
      rec.outcome !== 'no-state-db' && rec.attemptedCli
        ? await observeCliRemovals(rec.trackedChildren)
        : { remaining: args.found, reconciledContents: undefined }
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
    } else if (obs.remaining.length > 0) {
      outcome = (
        await unlinkVerifiedRolloutNames({
          ...args,
          found: obs.remaining,
          reconciledContents: obs.reconciledContents,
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
    return allRemovedByCli ? 'deletedUnreconciled' : ((args.kept[outcome] += 1), 'kept')
  }
  args.kept.protectedRoot += Number(removed.length === 0 && outcome === 'protected')
  return removed.length === 0 ? 'kept' : 'deleted'
}
