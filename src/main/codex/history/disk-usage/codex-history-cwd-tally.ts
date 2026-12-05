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

type LinkedInode = {
  bytes: number
  nlink: bigint
  hits: number
  discovered: boolean
  ineligible: boolean
  cwd: string | null
  baseName: string | null
}
export type FolderTallyEntry = Omit<LinkedInode, 'hits' | 'baseName'> & {
  key: string
  baseName: string
  linked: boolean
}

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
    if (record.type === 'session_meta' && !sawMeta) {
      if (readCodexNonUserOrigin(payload)) {
        return null
      }
      sawMeta = true
      const metaCwd = extractString(payload.cwd)
      if (metaCwd) {
        return parseWslUncPath(metaCwd) ? null : metaCwd
      }
    } else if (record.type === 'turn_context') {
      const turnCwd = extractString(payload.cwd)
      if (turnCwd && !parseWslUncPath(turnCwd)) {
        cwd = turnCwd
      }
    }
  }
  return cwd
}

async function readRolloutHeaderCwd(path: string, compressed: boolean, buf: Buffer) {
  if (compressed) {
    const raw = createReadStream(path, { highWaterMark: 16 * 1024 })
    const unpacked = zstdTranscriptStream(raw)
    try {
      const head = await readZstdTranscriptSlice(unpacked, HEADER_BYTES)
      return parseHeaderCwd(head.toString('utf8'), head.length < HEADER_BYTES)
    } catch {
      return null
    } finally {
      unpacked.destroy()
      raw.destroy()
    }
  }
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const n = readSync(fd, buf, 0, HEADER_BYTES, 0)
    return parseHeaderCwd(buf.toString('utf8', 0, n), n < HEADER_BYTES)
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close failure on read-only probe.
      }
    }
  }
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
  for (const home of homes) {
    const realDir = realpathIfPresent(join(home, WRITER_LOCKS), onError)
    if (!realDir || isProtected(realDir)) {
      continue
    }
    let handle
    try {
      if (!statSync(realDir).isDirectory()) {
        continue
      }
      hasLocksDir = true
      handle = openDirectorySync(realDir)
      for (let e = handle.readSync(); e && !overBudget(); e = handle.readSync()) {
        if (e.name.toLowerCase().endsWith('.lock')) {
          for (const id of extractCodexLockIds(e.name)) {
            lockedIds.add(id)
          }
        }
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        onError(error)
      }
    } finally {
      handle?.closeSync()
    }
  }
  return { hasLocksDir, lockedIds }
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
  const sweepHomes = new Set(
    request.sweepHomes
      .map((h) => realpathIfPresent(h, onError))
      .filter((h): h is string => h !== null)
  )
  const protectedRoots = request.protectedRoots
    .map((r) => realpathIfPresent(r, onError))
    .filter((r): r is string => r !== null && !sweepHomes.has(r))
  const isProtected = (dir: string) => protectedRoots.some((r) => isPathInsideOrEqual(r, dir))
  const { hasLocksDir, lockedIds } = listHomeWriterLocks(
    sweepHomes,
    isProtected,
    overBudget,
    onError
  )
  const headerBuf = Buffer.allocUnsafe(HEADER_BYTES)
  const bytesByCwd = new Map<string, number>()
  const linkedInodes = new Map<string, LinkedInode>()
  const archivedFresh = new Set<string>()
  const archivedUnlinked = new Map<string, number>()
  let capped = false

  const addCwd = (cwd: string, bytes: number): boolean => {
    const prev = bytesByCwd.get(cwd)
    if (prev === undefined && bytesByCwd.size >= MAX_DISTINCT_CWDS) {
      capped = true
      return false
    }
    bytesByCwd.set(cwd, (prev ?? 0) + bytes)
    return true
  }
  const takeArchived = (baseName: string | null): number => {
    const bytes = baseName ? (archivedUnlinked.get(baseName) ?? 0) : 0
    if (baseName && bytes > 0) {
      archivedUnlinked.delete(baseName)
    }
    return bytes
  }

  return {
    enabled: hasLocksDir,
    roleForFolder: (folder: string, real: string): 'archived' | 'sessions' | 'total' => {
      if (!sweepHomes.has(dirname(folder)) || isProtected(real)) {
        return 'total'
      }
      const name = basename(folder)
      return name === 'archived_sessions' ? 'archived' : name === 'sessions' ? 'sessions' : 'total'
    },
    observe: async (
      pending: FolderTallyEntry[],
      role: 'archived' | 'sessions',
      path: string,
      fileName: string,
      key: string,
      stats: BigIntStats,
      bytes: number
    ) => {
      if (!hasLocksDir || !codexPhysicalRolloutId(fileName)) {
        return
      }
      const compressed = fileName.endsWith('.zst')
      const baseName = compressed ? fileName.slice(0, -4) : fileName
      const fresh = Number(stats.mtimeNs / 1_000_000n) >= request.graceCutoffMs
      const linked = stats.nlink > 1n && stats.ino !== 0n
      const ineligible =
        fresh ||
        (role === 'sessions' &&
          (extractCodexLockIds(fileName).some((id) => lockedIds.has(id)) ||
            (compressed && stats.size > MAX_ZST_BYTES) ||
            archivedFresh.has(baseName)))
      if (role === 'sessions' && !linked && ineligible) {
        return
      }
      const existing = linked ? linkedInodes.get(key) : undefined
      const needHeader =
        role === 'sessions' && !ineligible && !existing?.ineligible && !existing?.cwd
      const cwd = needHeader ? await readRolloutHeaderCwd(path, compressed, headerBuf) : null
      if (role === 'sessions' && !linked && !cwd) {
        return
      }
      pending.push({
        key,
        baseName,
        bytes,
        nlink: stats.nlink,
        linked,
        discovered: role === 'sessions',
        ineligible: ineligible || (needHeader && !cwd),
        cwd
      })
    },
    commitFolder: (pending: FolderTallyEntry[]): boolean => {
      for (const e of pending) {
        if (!e.discovered && e.ineligible) {
          archivedFresh.add(e.baseName)
        }
        if (e.linked) {
          const existing = linkedInodes.get(e.key)
          if (existing) {
            existing.hits += 1
            existing.discovered ||= e.discovered
            existing.ineligible ||= e.ineligible
            existing.cwd ??= e.cwd
            existing.baseName ??= e.discovered ? e.baseName : null
            continue
          }
          if (linkedInodes.size >= MAX_TRACKED_ENTRIES) {
            capped = true
            return false
          }
          linkedInodes.set(e.key, {
            ...e,
            hits: 1,
            baseName: e.discovered ? e.baseName : null
          })
        } else if (!e.discovered && !e.ineligible) {
          if (!archivedUnlinked.has(e.baseName) && archivedUnlinked.size >= MAX_TRACKED_ENTRIES) {
            capped = true
            return false
          }
          archivedUnlinked.set(e.baseName, (archivedUnlinked.get(e.baseName) ?? 0) + e.bytes)
        } else if (e.cwd && !addCwd(e.cwd, e.bytes + takeArchived(e.baseName))) {
          return false
        }
      }
      return true
    },
    finalize: () => {
      for (const e of linkedInodes.values()) {
        if (e.discovered && !e.ineligible && e.cwd && BigInt(e.hits) >= e.nlink) {
          if (!addCwd(e.cwd, e.bytes + takeArchived(e.baseName))) {
            break
          }
        }
      }
      return { bytesByCwd: [...bytesByCwd.entries()], capped }
    }
  }
}

export type CodexHistoryCwdTally = ReturnType<typeof createCodexHistoryCwdTally>
