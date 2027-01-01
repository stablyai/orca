import { constants as fsConstants } from 'node:fs'
import { open, opendir, realpath, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import {
  extractConversationIdentifiers,
  extractWorkspaceIdentifiers,
  isExcludedDirectoryName,
  isSensitiveOrExcludedPath
} from '#shared/speech/dictation/dictation-symbol-extractor'
import type { WorkspaceSymbolCandidate } from '#shared/speech/dictation/dictation-vocabulary-types'
import { isDescendantOrEqualAsync } from '../filesystem/local-file-io/filesystem-path-containment'

const DEFAULT_MAX_FILES_SCANNED = 40
const DEFAULT_MAX_BYTES_PER_FILE = 64 * 1024
const DEFAULT_MAX_DIR_DEPTH = 4
const DEFAULT_MAX_ENTRIES_PER_DIR = 120
const DEFAULT_MAX_VISITED_ENTRIES = 600
const BINARY_PROBE_BYTES = 8 * 1024

const SCORE_ACTIVE_OPEN_FILE = 100
const SCORE_OPEN_FILE = 60
const SCORE_CONVERSATION_TERM = 50
const SCORE_RECENT_FILE_BASE = 20
const SCORE_RECENT_FILE_BONUS = 10
const MAX_COUNT_BONUS = 20

const OPEN_READ_NOFOLLOW_FLAGS =
  fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

export type OpenWorkspaceFileInput = {
  filePath: string
  active?: boolean
  dirtyDraftContent?: string
}

type ScanWorkspaceSymbolsOptions = {
  worktreePath: string
  openFiles?: readonly OpenWorkspaceFileInput[]
  conversationTexts?: readonly string[]
  maxFiles?: number
  maxBytesPerFile?: number
  signal?: AbortSignal
}

type VerifiedWorktreeFile = {
  realPath: string
  dev: number
  ino: number
  mtimeMs: number
}

function addWeightedIdentifiers(
  scores: Map<string, number>,
  counts: ReadonlyMap<string, number>,
  baseScore: number
): void {
  for (const [term, count] of counts) {
    const increment = baseScore + Math.min(count, MAX_COUNT_BONUS)
    const previous = scores.get(term) ?? 0
    scores.set(
      term,
      previous === 0 ? increment : Math.max(previous, increment) + Math.min(count, 5)
    )
  }
}

/**
 * Reads up to `maxBytes` from a pre-validated regular file using O_NOFOLLOW + fstat identity binding
 * so a symlink swap between containment validation and open cannot escape the worktree (CWE-367).
 */
export async function readVerifiedBoundedTextFile(
  target: Pick<VerifiedWorktreeFile, 'realPath' | 'dev' | 'ino'>,
  maxBytes: number
): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(target.realPath, OPEN_READ_NOFOLLOW_FLAGS)
    const openedStat = await handle.stat()
    if (!openedStat.isFile() || openedStat.dev !== target.dev || openedStat.ino !== target.ino) {
      return null
    }
    const buffer = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    if (bytesRead === 0) {
      return ''
    }
    const probeLen = Math.min(bytesRead, BINARY_PROBE_BYTES)
    if (buffer.subarray(0, probeLen).includes(0)) {
      return null
    }
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    if (handle) {
      try {
        await handle.close()
      } catch {
        // Ignore close errors on an already-closed descriptor.
      }
    }
  }
}

async function resolveSafeWorktreeFile(
  worktreeRootRealPath: string,
  candidatePath: string
): Promise<VerifiedWorktreeFile | null> {
  if (!candidatePath || candidatePath.includes('\0')) {
    return null
  }
  try {
    const resolved = resolve(worktreeRootRealPath, candidatePath)
    const real = await realpath(resolved)
    if (!(await isDescendantOrEqualAsync(real, worktreeRootRealPath))) {
      return null
    }
    const rel = relative(worktreeRootRealPath, real)
    if (!rel || isSensitiveOrExcludedPath(rel)) {
      return null
    }
    const info = await stat(real)
    if (!info.isFile()) {
      return null
    }
    return { realPath: real, dev: info.dev, ino: info.ino, mtimeMs: info.mtimeMs }
  } catch {
    return null
  }
}

async function collectRecentWorktreeFiles(
  worktreeRootRealPath: string,
  alreadyScanned: ReadonlySet<string>,
  remainingBudget: number,
  signal?: AbortSignal
): Promise<VerifiedWorktreeFile[]> {
  if (remainingBudget <= 0) {
    return []
  }
  const queue: { dirPath: string; depth: number }[] = [{ dirPath: worktreeRootRealPath, depth: 0 }]
  const discovered: VerifiedWorktreeFile[] = []
  let totalVisited = 0

  while (queue.length > 0 && totalVisited < DEFAULT_MAX_VISITED_ENTRIES) {
    if (signal?.aborted) {
      break
    }
    const current = queue.shift()!
    let dir: Awaited<ReturnType<typeof opendir>>
    try {
      dir = await opendir(current.dirPath)
    } catch {
      continue
    }
    let dirEntries = 0
    try {
      while (
        dirEntries < DEFAULT_MAX_ENTRIES_PER_DIR &&
        totalVisited < DEFAULT_MAX_VISITED_ENTRIES
      ) {
        if (signal?.aborted) {
          break
        }
        const entry = await dir.read()
        if (!entry) {
          break
        }
        dirEntries += 1
        totalVisited += 1
        if (entry.isSymbolicLink()) {
          continue
        }
        const fullPath = join(current.dirPath, entry.name)
        if (entry.isDirectory()) {
          if (current.depth < DEFAULT_MAX_DIR_DEPTH && !isExcludedDirectoryName(entry.name)) {
            queue.push({ dirPath: fullPath, depth: current.depth + 1 })
          }
          continue
        }
        if (!entry.isFile()) {
          continue
        }
        const rel = relative(worktreeRootRealPath, fullPath)
        if (isSensitiveOrExcludedPath(rel)) {
          continue
        }
        const safeFile = await resolveSafeWorktreeFile(worktreeRootRealPath, fullPath)
        if (!safeFile || alreadyScanned.has(safeFile.realPath)) {
          continue
        }
        discovered.push(safeFile)
      }
    } finally {
      try {
        await dir.close()
      } catch {
        // Ignore close errors when the directory iterator already closed.
      }
    }
  }

  discovered.sort(
    (left, right) =>
      right.mtimeMs - left.mtimeMs ||
      (left.realPath < right.realPath ? -1 : left.realPath > right.realPath ? 1 : 0)
  )
  return discovered.slice(0, remainingBudget)
}

/**
 * Asynchronously extracts sanitized symbol candidates from a worktree using strictly bounded I/O.
 * Rejects symlinks escaping the worktree root, secret/credential files, binaries, and build dirs.
 */
export async function scanWorkspaceSymbols(
  options: ScanWorkspaceSymbolsOptions
): Promise<WorkspaceSymbolCandidate[]> {
  if (!options.worktreePath || options.signal?.aborted) {
    return []
  }
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? DEFAULT_MAX_FILES_SCANNED, 100))
  const maxBytesPerFile = Math.max(
    1024,
    Math.min(options.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE, 256 * 1024)
  )

  let worktreeRootRealPath: string
  try {
    worktreeRootRealPath = await realpath(options.worktreePath)
  } catch {
    return []
  }

  const scores = new Map<string, number>()
  const scannedPaths = new Set<string>()
  const prioritizedOpenFiles = [...(options.openFiles ?? [])].sort(
    (left, right) => Number(Boolean(right.active)) - Number(Boolean(left.active))
  )

  for (const openFile of prioritizedOpenFiles) {
    if (scannedPaths.size >= maxFiles || options.signal?.aborted) {
      break
    }
    const safeFile = await resolveSafeWorktreeFile(worktreeRootRealPath, openFile.filePath)
    if (!safeFile || scannedPaths.has(safeFile.realPath)) {
      continue
    }
    scannedPaths.add(safeFile.realPath)
    const content =
      typeof openFile.dirtyDraftContent === 'string'
        ? openFile.dirtyDraftContent.slice(0, maxBytesPerFile)
        : await readVerifiedBoundedTextFile(safeFile, maxBytesPerFile)
    if (!content) {
      continue
    }
    addWeightedIdentifiers(
      scores,
      extractWorkspaceIdentifiers(content),
      openFile.active ? SCORE_ACTIVE_OPEN_FILE : SCORE_OPEN_FILE
    )
  }

  if (options.conversationTexts && options.conversationTexts.length > 0) {
    addWeightedIdentifiers(
      scores,
      extractConversationIdentifiers(options.conversationTexts),
      SCORE_CONVERSATION_TERM
    )
  }

  const remainingBudget = maxFiles - scannedPaths.size
  const recentFiles = await collectRecentWorktreeFiles(
    worktreeRootRealPath,
    scannedPaths,
    remainingBudget,
    options.signal
  )
  for (let index = 0; index < recentFiles.length; index += 1) {
    if (options.signal?.aborted) {
      break
    }
    const file = recentFiles[index]!
    const content = await readVerifiedBoundedTextFile(file, maxBytesPerFile)
    if (!content) {
      continue
    }
    const recencyBonus = Math.max(
      0,
      SCORE_RECENT_FILE_BONUS - Math.floor((index * 10) / Math.max(1, recentFiles.length))
    )
    addWeightedIdentifiers(
      scores,
      extractWorkspaceIdentifiers(content),
      SCORE_RECENT_FILE_BASE + recencyBonus
    )
  }

  return [...scores.entries()]
    .map(([term, score]) => ({ term, score }))
    .sort(
      (left, right) =>
        right.score - left.score || (left.term < right.term ? -1 : left.term > right.term ? 1 : 0)
    )
}
