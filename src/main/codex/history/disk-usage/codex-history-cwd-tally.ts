import { realpathSync, statSync, type BigIntStats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { openDirectorySync } from '../../../../shared/open-directory'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { extractCodexLockIds } from '../cleanup/codex-rollout-writer-lock'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import type { CodexHistoryCwdTallyRequest } from './codex-history-disk-usage-worker-protocol'
import {
  MAX_ZST_UNPACKED_BYTES,
  readRolloutHeaderCwd,
  readZstdFrameContentSize,
  ROLLOUT_HEADER_BYTES
} from './codex-history-rollout-header'

const MAX_DISTINCT_CWDS = 50_000
const MAX_TRACKED_ENTRIES = 200_000

type LinkedInode = {
  bytes: number
  nlink: bigint
  hits: number
  discovered: boolean
  ineligible: boolean
  cwd: string | null
  baseName: string | null
}
export type FolderTallyStage = {
  cwdBytes: Map<string, number>
  archivedByBase: Map<string, number | null>
  linked: Map<string, LinkedInode>
  takenArchived: Set<string>
  capped: boolean
}

function realpathIfPresent(path: string, onError: (error: unknown) => void): string | null {
  try {
    return realpathSync(path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      onError(error)
    }
    return null
  }
}

function atCap<K>(committed: Map<K, unknown>, staged: Map<K, unknown>, key: K, cap: number) {
  return !committed.has(key) && !staged.has(key) && committed.size + staged.size >= cap
}

function mergeLinked(target: LinkedInode, patch: Omit<LinkedInode, 'bytes' | 'nlink'>): void {
  target.hits += patch.hits
  target.discovered ||= patch.discovered
  target.ineligible ||= patch.ineligible
  target.cwd ??= patch.cwd
  target.baseName ??= patch.baseName
}

function listHomeWriterLocks(
  homes: ReadonlySet<string>,
  isProtected: (dir: string) => boolean,
  overBudget: () => boolean,
  onError: (error: unknown) => void
) {
  const lockedIds = new Set<string>()
  let hasLocksDir = false
  let unreadable = false
  const noteFail = (error: unknown): void => {
    unreadable = true
    onError(error)
  }
  for (const home of homes) {
    const realDir = realpathIfPresent(join(home, WRITER_LOCKS), noteFail)
    if (!realDir || isProtected(realDir)) {
      continue
    }
    let handle
    try {
      if (!statSync(realDir).isDirectory()) {
        unreadable = true
        continue
      }
      handle = openDirectorySync(realDir)
      hasLocksDir = true
      for (let e = handle.readSync(); e; e = handle.readSync()) {
        if (overBudget()) {
          unreadable = true
          break
        }
        if (e.name.toLowerCase().endsWith('.lock')) {
          extractCodexLockIds(e.name).forEach((id) => lockedIds.add(id))
        }
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        noteFail(error)
      }
    } finally {
      handle?.closeSync()
    }
  }
  return { hasLocksDir: hasLocksDir && !unreadable, lockedIds }
}

/**
 * Tracks sweep-eligible bytes per header cwd during the disk-usage walk, matching the sweep's
 * owned roots, protected ancestors, writer-lock fail-safe, grace period, `.zst` unpacked limit,
 * `archived_sessions`, and last-link hard-link rules with caps enforced at admission.
 */
export function createCodexHistoryCwdTally(
  request: CodexHistoryCwdTallyRequest,
  overBudget: () => boolean,
  onError: (error: unknown) => void
) {
  let unreadableHome = false
  const onSweepErr = (error: unknown): void => {
    unreadableHome = true
    onError(error)
  }
  const sweepHomes = new Set(
    request.sweepHomes.map((p) => realpathIfPresent(p, onSweepErr)).filter((p) => p !== null)
  )
  const protectedRoots = request.protectedRoots
    .map((p) => realpathIfPresent(p, onError))
    .filter((r): r is string => r !== null && !sweepHomes.has(r))
  const isProtected = (dir: string) => protectedRoots.some((r) => isPathInsideOrEqual(r, dir))
  const { hasLocksDir, lockedIds } = listHomeWriterLocks(
    sweepHomes,
    isProtected,
    overBudget,
    onError
  )
  const enabled = hasLocksDir && !unreadableHome
  const maxCwds = request.caps?.maxDistinctCwds ?? MAX_DISTINCT_CWDS
  const maxTracked = request.caps?.maxTrackedEntries ?? MAX_TRACKED_ENTRIES
  const headerBuf = Buffer.allocUnsafe(ROLLOUT_HEADER_BYTES)
  const bytesByCwd = new Map<string, number>()
  const linkedInodes = new Map<string, LinkedInode>()
  const archivedByBase = new Map<string, number | null>()
  let capped = false

  return {
    enabled,
    isProtected,
    beginFolder: (): FolderTallyStage => ({
      cwdBytes: new Map(),
      archivedByBase: new Map(),
      linked: new Map(),
      takenArchived: new Set(),
      capped: false
    }),
    roleForFolder: (folder: string, real: string): 'archived' | 'sessions' | 'total' => {
      if (!sweepHomes.has(dirname(folder)) || isProtected(real)) {
        return 'total'
      }
      const name = basename(folder)
      return name === 'archived_sessions' ? 'archived' : name === 'sessions' ? 'sessions' : 'total'
    },
    observe: (
      stage: FolderTallyStage,
      role: 'archived' | 'sessions',
      path: string,
      fileName: string,
      key: string | null,
      stats: BigIntStats,
      bytes: number
    ): void | Promise<void> => {
      if (!enabled || stage.capped || !codexPhysicalRolloutId(fileName)) {
        return
      }
      const compressed = fileName.endsWith('.zst')
      const baseName = compressed ? fileName.slice(0, -4) : fileName
      const linked = key !== null
      const discovered = role === 'sessions'
      const unpacked = compressed
        ? stats.size > MAX_ZST_UNPACKED_BYTES
          ? null
          : readZstdFrameContentSize(path, headerBuf)
        : 0n
      const ineligible =
        Number(stats.mtimeNs / 1_000_000n) >= request.graceCutoffMs ||
        (stats.nlink > 1n && !linked) ||
        (compressed && (unpacked === null || unpacked > MAX_ZST_UNPACKED_BYTES)) ||
        (discovered &&
          (extractCodexLockIds(fileName).some((id) => lockedIds.has(id)) ||
            archivedByBase.get(baseName) === null))
      if (discovered && !linked && ineligible) {
        return
      }
      const existing = linked ? (stage.linked.get(key) ?? linkedInodes.get(key)) : undefined
      const needHeader = discovered && !ineligible && !existing?.ineligible && !existing?.cwd
      const apply = (cwd: string | null): void => {
        if (stage.capped) {
          return
        }
        const finalIneligible = ineligible || (needHeader && !cwd)
        if (!discovered && (finalIneligible || !linked)) {
          if (atCap(archivedByBase, stage.archivedByBase, baseName, maxTracked)) {
            stage.capped = true
            return
          }
          const prev = stage.archivedByBase.has(baseName)
            ? stage.archivedByBase.get(baseName)
            : archivedByBase.get(baseName)
          if (finalIneligible) {
            stage.archivedByBase.set(baseName, null)
          } else if (prev !== null) {
            stage.archivedByBase.set(baseName, (prev ?? 0) + bytes)
          }
        }
        if (linked) {
          const patch = {
            hits: 1,
            discovered,
            ineligible: finalIneligible,
            cwd,
            baseName: discovered ? baseName : null
          }
          const staged = stage.linked.get(key)
          if (staged) {
            mergeLinked(staged, patch)
            return
          }
          if (atCap(linkedInodes, stage.linked, key, maxTracked)) {
            stage.capped = true
            return
          }
          stage.linked.set(key, { bytes, nlink: stats.nlink, ...patch })
          return
        }
        if (!discovered || !cwd) {
          return
        }
        if (atCap(bytesByCwd, stage.cwdBytes, cwd, maxCwds)) {
          stage.capped = true
          return
        }
        const a = stage.takenArchived.has(baseName) ? 0 : (archivedByBase.get(baseName) ?? 0)
        if (a > 0) {
          stage.takenArchived.add(baseName)
        }
        stage.cwdBytes.set(cwd, (stage.cwdBytes.get(cwd) ?? 0) + bytes + Math.max(a, 0))
      }
      const cwd = needHeader ? readRolloutHeaderCwd(path, compressed, headerBuf) : null
      return cwd instanceof Promise ? cwd.then(apply) : apply(cwd)
    },
    commitFolder: (stage: FolderTallyStage): boolean => {
      for (const baseName of stage.takenArchived) {
        archivedByBase.delete(baseName)
      }
      for (const [baseName, value] of stage.archivedByBase) {
        archivedByBase.set(baseName, value)
      }
      for (const [k, s] of stage.linked) {
        const existing = linkedInodes.get(k)
        if (existing) {
          mergeLinked(existing, s)
        } else {
          linkedInodes.set(k, s)
        }
      }
      for (const [cwd, delta] of stage.cwdBytes) {
        bytesByCwd.set(cwd, (bytesByCwd.get(cwd) ?? 0) + delta)
      }
      if (stage.capped) {
        capped = true
        return false
      }
      return true
    },
    finalize: () => {
      for (const e of linkedInodes.values()) {
        if (!e.discovered || e.ineligible || !e.cwd || BigInt(e.hits) < e.nlink) {
          continue
        }
        if (!bytesByCwd.has(e.cwd) && bytesByCwd.size >= maxCwds) {
          capped = true
          break
        }
        const archived = e.baseName ? (archivedByBase.get(e.baseName) ?? 0) : 0
        if (e.baseName && archived > 0) {
          archivedByBase.delete(e.baseName)
        }
        bytesByCwd.set(e.cwd, (bytesByCwd.get(e.cwd) ?? 0) + e.bytes + archived)
      }
      return { bytesByCwd: [...bytesByCwd.entries()], capped }
    }
  }
}

export type CodexHistoryCwdTally = ReturnType<typeof createCodexHistoryCwdTally>
