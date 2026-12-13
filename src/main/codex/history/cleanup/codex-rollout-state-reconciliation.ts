import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceCleanupCodexReconciliationReason as Reason } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  CODEX_DELETE_SESSION_ID_PATTERN,
  deleteCodexSessionWithCli,
  type SessionDeleteCliResult
} from '../../../ai-vault/deletion/session-delete-command'
import type { CodexStateThreadInfo } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { readCodexStateThreadInfoFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readName, type NameState } from './codex-rollout-name-states'
import {
  isPathSafeOutsideProtectedRoots,
  safeRealpathOutsideWsl,
  verifyReconcileGroupPaths,
  type ProtectedRoot
} from './codex-rollout-protected-roots'
import type { RolloutUnlinkBlock } from './codex-rollout-unlink-guard'
import {
  classifyCodexReconciliationCliFailure,
  mergeCodexReconciliationSummaries,
  probeCodexDeleteSupport,
  readHomeStateDbStatus,
  recordCodexReconciliationIssue,
  rolloutPathWithZstTwin,
  type CodexDeleteSupportProbe,
  type DbGroup,
  type TrackedChildFile
} from './codex-rollout-reconcile-checks'
import {
  fsIdentityKey,
  groupDbEntries,
  inspectReconcileDbGroup,
  pathKey
} from './codex-rollout-reconcile-unlink'

export { mergeCodexReconciliationSummaries, recordCodexReconciliationIssue }
export type CodexSessionCliDeleter = (args: {
  homePath: string
  sessionId: string
  signal?: AbortSignal
}) => Promise<SessionDeleteCliResult>
type SkipReason = 'cli-unavailable' | 'cli-unsupported'
type FailReason = Exclude<Reason, SkipReason>
type Block = 'changedMidCheck' | 'openInCodex' | 'protected' | 'spawnedChild' | RolloutUnlinkBlock
type ReconcileMeta = { attemptedCli: boolean; trackedChildren?: readonly TrackedChildFile[] }
export type CodexRolloutReconcileResult =
  | { outcome: 'no-state-db' }
  | ({ outcome: 'reconciled' } & ReconcileMeta)
  | ({ outcome: 'skipped'; reason: SkipReason } & ReconcileMeta)
  | ({ outcome: 'failed'; reason: FailReason; error: string } & ReconcileMeta)
  | ({ outcome: 'blocked'; block: Block } & ReconcileMeta)
export type ReconcileBeforeUnlinkArgs = {
  found: readonly NameState[]
  versions: ReadonlyMap<string, string>
  rolloutId: string
  threadId: string | null
  protectedRoots: readonly ProtectedRoot[]
  isPendingTargetThread?: (threadId: string) => boolean
  shouldDeletePath?: (filePath: string) => Promise<boolean>
  prepareChildren?: (threadIds: readonly string[]) => Promise<void>
  isChildOpen?: (threadId: string) => Promise<boolean>
  isChildReferenced?: (threadId: string) => Promise<boolean>
  isOpen: () => Promise<boolean>
  beforeUnlink?: () => Promise<RolloutUnlinkBlock | null>
  verifyUnchanged?: () => Promise<boolean>
  onAttemptCli?: (children: readonly TrackedChildFile[]) => void
  signal?: AbortSignal
}
type Result = CodexRolloutReconcileResult
export type CodexRolloutStateReconciler = {
  reconcileBeforeUnlink(args: ReconcileBeforeUnlinkArgs): Promise<Result>
}

/** Sweep-scoped reconciler: verifies state_*.sqlite invariants and reconciles via `codex delete`. */
export function createCodexRolloutStateReconciler(
  deps: {
    deleteSession?: CodexSessionCliDeleter
    probeDeleteSupport?: (signal?: AbortSignal) => Promise<CodexDeleteSupportProbe>
    readStateThreadInfo?: (dbPath: string, threadId: string) => Promise<CodexStateThreadInfo>
  } = {}
): CodexRolloutStateReconciler {
  const deleteSession = deps.deleteSession ?? deleteCodexSessionWithCli
  const probeFn = deps.probeDeleteSupport ?? (deps.deleteSession ? null : probeCodexDeleteSupport)
  const readInfo = deps.readStateThreadInfo ?? readCodexStateThreadInfoFromWorker
  let probePromise: Promise<CodexDeleteSupportProbe> | null = null
  let probeSettled = false
  let cliSkip: SkipReason | null = null
  let cliTrip: 'cli-timeout' | 'cli-failed' | null = null
  let timeouts = 0
  let failures = 0
  const archivedOf = async (h: string): Promise<readonly string[] | 'blocked' | null> => {
    const res = await safeRealpathOutsideWsl(join(h, 'archived_sessions'))
    return res.kind === 'blocked'
      ? 'blocked'
      : res.kind === 'absent'
        ? []
        : readdir(res.realPath).catch((e: unknown) => (isDefinitiveAbsence(e) ? [] : null))
  }

  return {
    async reconcileBeforeUnlink(args): Promise<Result> {
      let attemptedCli = false
      const trackedByPath = new Map<string, TrackedChildFile>()
      const groupChildren = new Map<DbGroup, Map<string, string>>()
      const vettedChildIds = new Set<string>()
      const tracked = () => (trackedByPath.size > 0 ? [...trackedByPath.values()] : undefined)
      const meta = (): ReconcileMeta => ({ attemptedCli, trackedChildren: tracked() })
      const fail = (reason: FailReason, error: string): Result => ({
        outcome: 'failed',
        reason,
        error,
        ...meta()
      })
      const blk = (block: Block): Result => ({ outcome: 'blocked', block, ...meta() })
      const skip = (reason: SkipReason): Result => ({ outcome: 'skipped', reason, ...meta() })

      const grouped = await groupDbEntries(args.found, readHomeStateDbStatus)
      if (!grouped.ok) {
        return fail('state-db-unreadable', grouped.error)
      }
      const { groups } = grouped
      if (groups.length === 0) {
        return { outcome: 'no-state-db' }
      }
      if (!args.threadId || !CODEX_DELETE_SESSION_ID_PATTERN.test(args.threadId)) {
        return fail('invalid-thread-id', 'Invalid Codex thread ID.')
      }
      const sessionId = args.threadId
      const isReverted = args.rolloutId !== sessionId

      const inspections = await Promise.all(
        groups.map((group) =>
          inspectReconcileDbGroup({ ...args, group, sessionId, isReverted, readInfo, archivedOf })
        )
      )
      for (let i = 0; i < inspections.length; i += 1) {
        const res = inspections[i]
        if (res.kind !== 'ok') {
          return res.kind === 'unreadable' ? fail('state-db-unreadable', res.error) : blk(res.block)
        }
        groupChildren.set(groups[i], new Map(res.children))
        res.children.forEach(([id]) => vettedChildIds.add(id))
        res.tracked.forEach((f) => trackedByPath.set(pathKey(f.path), f))
      }
      if (isReverted) {
        return { outcome: 'no-state-db' }
      }

      const reconciled = new Set<string>()
      const checkGroupPaths = (g: DbGroup) =>
        verifyReconcileGroupPaths({
          ...args,
          dbDir: g.dbDir,
          homes: g.homes.map((h) => h.homePath),
          readEntry: readName,
          reconciled
        })
      const verify = async (g: DbGroup, homePath: string): Promise<Block | null> => {
        const b = await args.beforeUnlink?.()
        if (b) {
          return b
        }
        const liveDb = await readHomeStateDbStatus(homePath)
        const liveKey = liveDb.kind === 'present' ? await fsIdentityKey(liveDb.stateDbPath) : null
        if (
          liveDb.kind !== 'present' ||
          !liveKey ||
          liveKey !== g.sqliteKey ||
          liveDb.dbDir !== g.dbDir
        ) {
          return 'changedMidCheck'
        }
        const liveInfo = await readInfo(liveDb.stateDbPath, sessionId)
        const vetted = groupChildren.get(g)
        if (
          !liveInfo.ok ||
          liveInfo.children.some((c) => !c.rolloutPath || vetted?.get(c.id) !== c.rolloutPath)
        ) {
          return 'spawnedChild'
        }
        const p = await checkGroupPaths(g)
        if (p !== 'ok') {
          return p
        }
        if (await args.isOpen()) {
          return 'openInCodex'
        }
        if (args.isChildOpen && vettedChildIds.size > 0) {
          const open = await Promise.all([...vettedChildIds].map((id) => args.isChildOpen!(id)))
          if (open.includes(true)) {
            return 'spawnedChild'
          }
        }
        const unseen = [
          ...new Set(
            liveInfo.children.flatMap((c) =>
              rolloutPathWithZstTwin(c.rolloutPath!).filter((fp) => !trackedByPath.has(pathKey(fp)))
            )
          )
        ]
        const childChecks = await Promise.all([
          ...unseen.map((fp) =>
            isPathSafeOutsideProtectedRoots(fp, args.protectedRoots).then(
              (r) => r.safe && !r.exists
            )
          ),
          ...[...trackedByPath.values()].map(async (f) => {
            const safe = await isPathSafeOutsideProtectedRoots(f.path, args.protectedRoots)
            if (!safe.safe || !safe.exists) {
              return safe.safe
            }
            const st = await lstat(f.path, { bigint: true }).catch((e: unknown) =>
              isDefinitiveAbsence(e) ? 'absent' : null
            )
            return (
              st === 'absent' ||
              Boolean(st?.isFile() && (await args.shouldDeletePath?.(f.path).catch(() => false)))
            )
          })
        ])
        if (childChecks.includes(false)) {
          return 'spawnedChild'
        }
        return args.verifyUnchanged && !(await args.verifyUnchanged())
          ? 'forkIndexIncomplete'
          : null
      }

      const prePathBlock = (await Promise.all(groups.map(checkGroupPaths))).find((p) => p !== 'ok')
      if (prePathBlock) {
        return blk(prePathBlock)
      }

      const step = async (gi: number, hi: number): Promise<CodexRolloutReconcileResult> => {
        if (gi >= groups.length) {
          return { outcome: 'reconciled', attemptedCli, trackedChildren: tracked() }
        }
        const group = groups[gi]
        const homePath = group.homes[hi].homePath
        const b = await verify(group, homePath)
        if (b) {
          return blk(b)
        }
        args.signal?.throwIfAborted()
        if (cliSkip) {
          return skip(cliSkip)
        }
        if (cliTrip) {
          return fail(cliTrip, 'Skipped after repeated Codex CLI failures.')
        }
        if (probeFn) {
          const ranProbe = !probeSettled
          const probe = await (probePromise ??= probeFn(args.signal))
          probeSettled = true
          if (probe === 'cli-unavailable' || probe === 'cli-unsupported') {
            return skip((cliSkip = probe))
          }
          if (ranProbe) {
            const postProbe = await verify(group, homePath)
            if (postProbe) {
              return blk(postProbe)
            }
          }
        }
        attemptedCli = true
        args.onAttemptCli?.(tracked() ?? [])
        const cli = await deleteSession({ homePath, sessionId, signal: args.signal })
        args.signal?.throwIfAborted()
        const remaining = await Promise.all(group.entries.map((e) => readName(e.name)))
        group.entries.forEach((e, i) => !remaining[i] && e.content && reconciled.add(e.content))
        if (cli.outcome === 'deleted' || cli.outcome === 'not-found') {
          timeouts = failures = 0
          return step(gi + 1, 0)
        }
        if (await args.isOpen()) {
          return blk('openInCodex')
        }
        const reason = classifyCodexReconciliationCliFailure(cli.error)
        if (reason === 'cli-unavailable' || reason === 'cli-unsupported') {
          return skip((cliSkip = reason))
        }
        if (remaining.every((s) => s === null)) {
          timeouts = failures = 0
          return step(gi + 1, 0)
        }
        if (reason !== 'cli-timeout' && hi + 1 < group.homes.length) {
          return step(gi, hi + 1)
        }
        if (reason === 'cli-timeout' ? ++timeouts >= 2 : ++failures >= 3) {
          cliTrip = reason === 'cli-timeout' ? 'cli-timeout' : 'cli-failed'
        }
        return fail(reason, cli.error)
      }
      return step(0, 0)
    }
  }
}
