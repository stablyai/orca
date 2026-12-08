import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceCleanupCodexReconciliationReason as Reason } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison as norm } from '../../../../shared/file-access/cross-platform-path'
import {
  CODEX_DELETE_SESSION_ID_PATTERN,
  deleteCodexSessionWithCli,
  type SessionDeleteCliResult
} from '../../../ai-vault/deletion/session-delete-command'
import type { CodexStateThreadInfo } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { readCodexStateThreadInfoFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readName, type NameState } from './codex-rollout-name-states'
import {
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
  type CodexDeleteSupportProbe,
  type DbGroup,
  type HomeStateDbStatus,
  type TrackedChildFile
} from './codex-rollout-reconcile-checks'
import { inspectReconcileDbGroup } from './codex-rollout-reconcile-unlink'

export { mergeCodexReconciliationSummaries, recordCodexReconciliationIssue }
export type CodexSessionCliDeleter = (args: {
  homePath: string
  sessionId: string
  signal?: AbortSignal
}) => Promise<SessionDeleteCliResult>
type SkipReason = 'cli-unavailable' | 'cli-unsupported'
type FailReason = Exclude<Reason, SkipReason>
type Block = 'changedMidCheck' | 'openInCodex' | 'protected' | 'spawnedChild' | RolloutUnlinkBlock
export type CodexRolloutReconcileResult =
  | { outcome: 'no-state-db' }
  | { outcome: 'reconciled'; attemptedCli: boolean; trackedChildren?: readonly TrackedChildFile[] }
  | {
      outcome: 'skipped'
      reason: SkipReason
      attemptedCli: boolean
      trackedChildren?: readonly TrackedChildFile[]
    }
  | {
      outcome: 'failed'
      reason: FailReason
      error: string
      attemptedCli: boolean
      trackedChildren?: readonly TrackedChildFile[]
    }
  | {
      outcome: 'blocked'
      block: Block
      attemptedCli: boolean
      trackedChildren?: readonly TrackedChildFile[]
    }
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
  signal?: AbortSignal
}
export type CodexRolloutStateReconciler = {
  reconcileBeforeUnlink(args: ReconcileBeforeUnlinkArgs): Promise<CodexRolloutReconcileResult>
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
  const homeCache = new Map<string, Promise<HomeStateDbStatus>>()
  const archivedCache = new Map<string, Promise<readonly string[] | 'blocked' | null>>()
  let probePromise: Promise<CodexDeleteSupportProbe> | null = null
  let cliSkip: SkipReason | null = null
  let cliTrip: 'cli-timeout' | 'cli-failed' | null = null
  let timeouts = 0
  let failures = 0
  const statusOf = (h: string) =>
    homeCache.get(h) ?? homeCache.set(h, readHomeStateDbStatus(h)).get(h)!
  const archivedOf = (h: string) =>
    archivedCache.get(h) ??
    archivedCache
      .set(
        h,
        safeRealpathOutsideWsl(join(h, 'archived_sessions')).then(
          async (res): Promise<readonly string[] | 'blocked' | null> =>
            res.kind === 'blocked'
              ? 'blocked'
              : res.kind === 'absent'
                ? []
                : await readdir(res.realPath).catch((e: unknown) =>
                    isDefinitiveAbsence(e) ? [] : null
                  )
        )
      )
      .get(h)!

  return {
    async reconcileBeforeUnlink(args): Promise<CodexRolloutReconcileResult> {
      let attemptedCli = false
      const trackedByPath = new Map<string, TrackedChildFile>()
      const vettedChildIds = new Set<string>()
      const tracked = () => (trackedByPath.size > 0 ? [...trackedByPath.values()] : undefined)
      const fail = (reason: FailReason, error: string): CodexRolloutReconcileResult => ({
        outcome: 'failed',
        reason,
        error,
        attemptedCli,
        trackedChildren: tracked()
      })
      const blk = (block: Block): CodexRolloutReconcileResult => ({
        outcome: 'blocked',
        block,
        attemptedCli,
        trackedChildren: tracked()
      })
      const skip = (reason: SkipReason): CodexRolloutReconcileResult => ({
        outcome: 'skipped',
        reason,
        attemptedCli,
        trackedChildren: tracked()
      })

      const realEntries = args.found.filter((s) => s.isHardLink && !s.name.isLegacyCopy)
      const byDb = new Map<string, DbGroup>()
      for (const [homePath, st] of await Promise.all(
        [...new Set(realEntries.map((s) => s.name.home))].map(
          async (h) => [h, await statusOf(h)] as const
        )
      )) {
        if (st.kind === 'unreadable') {
          return fail('state-db-unreadable', st.error)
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
      for (const g of groups) {
        g.homes.sort((a, b) => Number(b.isStore) - Number(a.isStore))
      }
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
          inspectReconcileDbGroup({
            ...args,
            group,
            sessionId,
            isReverted,
            readInfo,
            archivedOf
          })
        )
      )
      for (const res of inspections) {
        if (res.kind === 'unreadable') {
          return fail('state-db-unreadable', res.error)
        }
        if (res.kind === 'blocked') {
          return blk(res.block)
        }
        for (const id of res.childIds) {
          vettedChildIds.add(id)
        }
        for (const f of res.tracked) {
          trackedByPath.set(norm(f.path), f)
        }
      }
      if (isReverted) {
        return { outcome: 'no-state-db' }
      }

      const reconciled = new Set<string>()
      const verify = async (g: DbGroup): Promise<Block | null> => {
        const b = await args.beforeUnlink?.()
        if (b) {
          return b
        }
        const p = await verifyReconcileGroupPaths({
          ...args,
          dbDir: g.dbDir,
          homes: g.homes.map((h) => h.homePath),
          readEntry: readName,
          reconciled
        })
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
        return args.verifyUnchanged && !(await args.verifyUnchanged())
          ? 'forkIndexIncomplete'
          : null
      }

      const step = async (gi: number, hi: number): Promise<CodexRolloutReconcileResult> => {
        if (gi >= groups.length) {
          return { outcome: 'reconciled', attemptedCli, trackedChildren: tracked() }
        }
        const group = groups[gi]
        const b = await verify(group)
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
          const probe = await (probePromise ??= probeFn(args.signal))
          if (probe === 'cli-unavailable' || probe === 'cli-unsupported') {
            return skip((cliSkip = probe))
          }
        }
        attemptedCli = true
        const cli = await deleteSession({
          homePath: group.homes[hi].homePath,
          sessionId,
          signal: args.signal
        })
        args.signal?.throwIfAborted()
        const remaining = await Promise.all(group.entries.map((e) => readName(e.name)))
        group.entries.forEach((e, i) => {
          if (!remaining[i] && e.content) {
            reconciled.add(e.content)
          }
        })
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
