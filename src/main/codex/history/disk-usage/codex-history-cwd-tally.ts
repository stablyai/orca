import {
  closeSync,
  createReadStream,
  openSync,
  readSync,
  realpathSync,
  statSync,
  type BigIntStats
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { openDirectorySync } from '../../../../shared/open-directory'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import {
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { extractCodexLockIds } from '../cleanup/codex-rollout-writer-lock'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import type { CodexHistoryCwdTallyRequest } from './codex-history-disk-usage-worker-protocol'

const HEADER_BYTES = 4096
// Sweep keeps .zst rollouts over 64 MiB unpacked; a compressed file larger than that is kept too.
const MAX_ZST_BYTES = 64n * 1024n * 1024n
const MAX_DISTINCT_CWDS = 50_000
const MAX_TRACKED_ENTRIES = 200_000

export type FolderTallyEntry = {
  key: string
  baseName: string | null
  bytes: number
  nlink: bigint
  linked: boolean
  discovered: boolean
  ineligible: boolean
  cwd: string | null
}
type LinkedInode = FolderTallyEntry & { hits: number }

function parseHeaderCwd(text: string, eof: boolean): string | null {
  const lines = text.split(/\r?\n/)
  let sawMeta = false
  let cwd: string | null = null
  for (let i = 0, n = eof ? lines.length : lines.length - 1; i < n; i += 1) {
    const record = parseJsonObject(lines[i].trim())
    const payload = asRecord(record?.payload)
    if (!record || !payload) {
      continue
    }
    const found = extractString(payload.cwd)
    if (record.type === 'session_meta' && !sawMeta) {
      if (readCodexNonUserOrigin(payload)) {
        return null
      }
      sawMeta = true
      if (found) {
        return parseWslUncPath(found) ? null : found
      }
    } else if (record.type === 'turn_context' && found && !parseWslUncPath(found)) {
      cwd = found
    }
  }
  return cwd
}

function readHeaderCwd(
  path: string,
  compressed: boolean,
  buf: Buffer
): string | null | Promise<string | null> {
  if (!compressed) {
    try {
      const fd = openSync(path, 'r')
      try {
        const n = readSync(fd, buf, 0, HEADER_BYTES, 0)
        return parseHeaderCwd(buf.toString('utf8', 0, n), n < HEADER_BYTES)
      } finally {
        closeSync(fd)
      }
    } catch {
      return null
    }
  }
  const raw = createReadStream(path, { highWaterMark: 16 * 1024 })
  const unpacked = zstdTranscriptStream(raw)
  return readZstdTranscriptSlice(unpacked, HEADER_BYTES)
    .then((head) => parseHeaderCwd(head.toString('utf8'), head.length < HEADER_BYTES))
    .catch(() => null)
    .finally(() => {
      unpacked.destroy()
      raw.destroy()
    })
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
 * owned roots, writer-lock fail-safe, grace period, `.zst`, `archived_sessions`, and last-link
 * hard-link rules with memory bounded to O(distinct cwds + linked inodes).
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
  const headerBuf = Buffer.allocUnsafe(HEADER_BYTES)
  const bytesByCwd = new Map<string, number>()
  const linkedInodes = new Map<string, LinkedInode>()
  // Null marks an ineligible archived copy (fresh or oversized .zst); a number sums eligible copies.
  const archivedByBase = new Map<string, number | null>()
  let capped = false

  const addWithArchived = (cwd: string, bytes: number, baseName: string | null): boolean => {
    const prev = bytesByCwd.get(cwd)
    if (prev === undefined && bytesByCwd.size >= MAX_DISTINCT_CWDS) {
      capped = true
      return false
    }
    const archived = baseName ? (archivedByBase.get(baseName) ?? 0) : 0
    if (baseName && archived > 0) {
      archivedByBase.delete(baseName)
    }
    bytesByCwd.set(cwd, (prev ?? 0) + bytes + archived)
    return true
  }

  return {
    enabled,
    roleForFolder: (folder: string, real: string): 'archived' | 'sessions' | 'total' => {
      if (!sweepHomes.has(dirname(folder)) || isProtected(real)) {
        return 'total'
      }
      const name = basename(folder)
      return name === 'archived_sessions' ? 'archived' : name === 'sessions' ? 'sessions' : 'total'
    },
    observe: (
      pending: FolderTallyEntry[],
      role: 'archived' | 'sessions',
      path: string,
      fileName: string,
      key: string | null,
      stats: BigIntStats,
      bytes: number
    ): void | Promise<void> => {
      if (!enabled || !codexPhysicalRolloutId(fileName)) {
        return
      }
      const compressed = fileName.endsWith('.zst')
      const baseName = compressed ? fileName.slice(0, -4) : fileName
      const linked = key !== null
      const discovered = role === 'sessions'
      const ineligible =
        Number(stats.mtimeNs / 1_000_000n) >= request.graceCutoffMs ||
        (stats.nlink > 1n && !linked) ||
        (compressed && stats.size > MAX_ZST_BYTES) ||
        (discovered &&
          (extractCodexLockIds(fileName).some((id) => lockedIds.has(id)) ||
            archivedByBase.get(baseName) === null))
      if (discovered && !linked && ineligible) {
        return
      }
      const existing = linked ? linkedInodes.get(key) : undefined
      const needHeader = discovered && !ineligible && !existing?.ineligible && !existing?.cwd
      const finish = (cwd: string | null): void => {
        if (!discovered || linked || cwd) {
          pending.push({
            key: key ?? `path:${path}`,
            baseName,
            bytes,
            nlink: stats.nlink,
            linked,
            discovered,
            ineligible: ineligible || (needHeader && !cwd),
            cwd
          })
        }
      }
      const cwd = needHeader ? readHeaderCwd(path, compressed, headerBuf) : null
      return cwd instanceof Promise ? cwd.then(finish) : finish(cwd)
    },
    commitFolder: (pending: FolderTallyEntry[]): boolean => {
      for (const e of pending) {
        if (!e.discovered && e.baseName && (e.ineligible || !e.linked)) {
          if (!archivedByBase.has(e.baseName) && archivedByBase.size >= MAX_TRACKED_ENTRIES) {
            capped = true
            return false
          }
          const prev = archivedByBase.get(e.baseName)
          if (e.ineligible) {
            archivedByBase.set(e.baseName, null)
          } else if (prev !== null) {
            archivedByBase.set(e.baseName, (prev ?? 0) + e.bytes)
          }
        }
        if (e.linked) {
          const existing = linkedInodes.get(e.key)
          if (existing) {
            existing.hits += 1
            existing.discovered ||= e.discovered
            existing.ineligible ||= e.ineligible
            existing.cwd ??= e.cwd
            existing.baseName ??= e.discovered ? e.baseName : null
          } else if (linkedInodes.size >= MAX_TRACKED_ENTRIES) {
            capped = true
            return false
          } else {
            linkedInodes.set(e.key, { ...e, hits: 1, baseName: e.discovered ? e.baseName : null })
          }
        } else if (e.discovered && e.cwd && !addWithArchived(e.cwd, e.bytes, e.baseName)) {
          return false
        }
      }
      return true
    },
    finalize: () => {
      for (const e of linkedInodes.values()) {
        if (e.discovered && !e.ineligible && e.cwd && BigInt(e.hits) >= e.nlink) {
          if (!addWithArchived(e.cwd, e.bytes, e.baseName)) {
            break
          }
        }
      }
      return { bytesByCwd: [...bytesByCwd.entries()], capped }
    }
  }
}

export type CodexHistoryCwdTally = ReturnType<typeof createCodexHistoryCwdTally>
