import { opendir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import {
  extractConversationIdentifiers,
  extractWorkspaceIdentifiers,
  isExcludedDirectoryName,
  isSensitiveOrExcludedPath
} from '#shared/speech/dictation/dictation-symbol-extractor'
import type {
  DictationWorkspaceSymbolsResult,
  WorkspaceSymbolCandidate
} from '#shared/speech/dictation/dictation-vocabulary-types'
import {
  DEFAULT_SCANNER_FS_OPS,
  readVerifiedWorktreeTextFile,
  readVerifiedWorktreeTextFiles,
  resolveWorktreeRelativeSegments,
  verifyContainedWorktreeDraftPath,
  type WorkspaceScannerFsOps
} from './worktree-safe-file-reader'

export { readVerifiedWorktreeTextFile, type WorkspaceScannerFsOps }

const DEFAULT_MAX_FILES_SCANNED = 40
const DEFAULT_MAX_BYTES_PER_FILE = 64 * 1024
const DEFAULT_MAX_DIR_DEPTH = 4
const DEFAULT_MAX_ENTRIES_PER_DIR = 120
const DEFAULT_MAX_VISITED_ENTRIES = 600

const SCORE_ACTIVE_OPEN_FILE = 100
const SCORE_OPEN_FILE = 60
const SCORE_CONVERSATION_TERM = 50
const SCORE_RECENT_FILE_BASE = 20
const SCORE_RECENT_FILE_BONUS = 10
const MAX_COUNT_BONUS = 20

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
  fsOps?: WorkspaceScannerFsOps
}

type DiscoveredWorktreeFile = {
  relativePath: string
  canonicalPath: string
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

async function collectRecentWorktreeFiles(
  worktreeRootRealPath: string,
  alreadyScanned: ReadonlySet<string>,
  remainingBudget: number,
  fsOps: WorkspaceScannerFsOps,
  signal?: AbortSignal
): Promise<DiscoveredWorktreeFile[]> {
  if (remainingBudget <= 0) {
    return []
  }
  const queue: { dirPath: string; depth: number }[] = [{ dirPath: worktreeRootRealPath, depth: 0 }]
  const discovered: DiscoveredWorktreeFile[] = []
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
        if (!rel || isSensitiveOrExcludedPath(rel) || alreadyScanned.has(fullPath)) {
          continue
        }
        const info = await fsOps.lstat(fullPath).catch(() => null)
        if (!info || info.isSymbolicLink() || !info.isFile()) {
          continue
        }
        discovered.push({ relativePath: rel, canonicalPath: fullPath, mtimeMs: info.mtimeMs })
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
      (left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0)
  )
  return discovered.slice(0, remainingBudget)
}

/**
 * Asynchronously extracts filtered symbol candidates from a worktree using strictly bounded I/O,
 * reporting whether the scan finished without aborting so callers never cache incomplete scans.
 */
export async function scanWorkspaceSymbolsWithStatus(
  options: ScanWorkspaceSymbolsOptions
): Promise<DictationWorkspaceSymbolsResult> {
  if (!options.worktreePath) {
    return { candidates: [], completed: true }
  }
  if (options.signal?.aborted) {
    return { candidates: [], completed: false }
  }
  const fsOps = options.fsOps ?? DEFAULT_SCANNER_FS_OPS
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? DEFAULT_MAX_FILES_SCANNED, 100))
  const maxBytesPerFile = Math.max(
    1024,
    Math.min(options.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE, 256 * 1024)
  )

  let worktreeRootRealPath: string
  try {
    worktreeRootRealPath = await fsOps.realpath(options.worktreePath)
  } catch {
    return { candidates: [], completed: false }
  }

  const scores = new Map<string, number>()
  const scannedPaths = new Set<string>()
  const prioritizedOpenFiles = [...(options.openFiles ?? [])].sort(
    (left, right) => Number(Boolean(right.active)) - Number(Boolean(left.active))
  )

  const pendingDiskOpenFiles: {
    filePath: string
    relativePath: string
    targetPath: string
    active: boolean
  }[] = []

  for (const openFile of prioritizedOpenFiles) {
    if (scannedPaths.size + pendingDiskOpenFiles.length >= maxFiles || options.signal?.aborted) {
      break
    }
    const parsed = resolveWorktreeRelativeSegments(
      worktreeRootRealPath,
      openFile.filePath,
      options.worktreePath
    )
    if (!parsed || scannedPaths.has(parsed.targetPath)) {
      continue
    }
    if (typeof openFile.dirtyDraftContent === 'string') {
      const verifiedPath = await verifyContainedWorktreeDraftPath(
        worktreeRootRealPath,
        openFile.filePath,
        options.worktreePath,
        fsOps
      )
      if (!verifiedPath) {
        continue
      }
      scannedPaths.add(parsed.targetPath)
      const content = openFile.dirtyDraftContent.slice(0, maxBytesPerFile)
      if (content) {
        addWeightedIdentifiers(
          scores,
          extractWorkspaceIdentifiers(content, parsed.relativePath),
          openFile.active ? SCORE_ACTIVE_OPEN_FILE : SCORE_OPEN_FILE
        )
      }
      continue
    }
    scannedPaths.add(parsed.targetPath)
    pendingDiskOpenFiles.push({
      filePath: openFile.filePath,
      relativePath: parsed.relativePath,
      targetPath: parsed.targetPath,
      active: Boolean(openFile.active)
    })
  }

  if (pendingDiskOpenFiles.length > 0 && !options.signal?.aborted) {
    const openContents = await readVerifiedWorktreeTextFiles(
      worktreeRootRealPath,
      pendingDiskOpenFiles.map((entry) => entry.filePath),
      maxBytesPerFile,
      { rawWorktreePath: options.worktreePath, fsOps, signal: options.signal }
    )
    for (let index = 0; index < pendingDiskOpenFiles.length; index += 1) {
      const content = openContents[index]
      if (!content) {
        continue
      }
      const entry = pendingDiskOpenFiles[index]!
      addWeightedIdentifiers(
        scores,
        extractWorkspaceIdentifiers(content, entry.relativePath),
        entry.active ? SCORE_ACTIVE_OPEN_FILE : SCORE_OPEN_FILE
      )
    }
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
    fsOps,
    options.signal
  )
  if (recentFiles.length > 0 && !options.signal?.aborted) {
    const recentContents = await readVerifiedWorktreeTextFiles(
      worktreeRootRealPath,
      recentFiles.map((file) => file.canonicalPath),
      maxBytesPerFile,
      { fsOps, signal: options.signal }
    )
    for (let index = 0; index < recentFiles.length; index += 1) {
      const content = recentContents[index]
      if (!content) {
        continue
      }
      const file = recentFiles[index]!
      const recencyBonus = Math.max(
        0,
        SCORE_RECENT_FILE_BONUS - Math.floor((index * 10) / Math.max(1, recentFiles.length))
      )
      addWeightedIdentifiers(
        scores,
        extractWorkspaceIdentifiers(content, file.relativePath),
        SCORE_RECENT_FILE_BASE + recencyBonus
      )
    }
  }

  const candidates = [...scores.entries()]
    .map(([term, score]) => ({ term, score }))
    .sort(
      (left, right) =>
        right.score - left.score || (left.term < right.term ? -1 : left.term > right.term ? 1 : 0)
    )
  return { candidates, completed: !options.signal?.aborted }
}

/**
 * Asynchronously extracts filtered symbol candidates from a worktree using strictly bounded I/O.
 * Rejects symlinks escaping the worktree root, secret/credential files, binaries, and build dirs.
 */
export async function scanWorkspaceSymbols(
  options: ScanWorkspaceSymbolsOptions
): Promise<WorkspaceSymbolCandidate[]> {
  return (await scanWorkspaceSymbolsWithStatus(options)).candidates
}
