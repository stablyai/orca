import { opendir } from 'node:fs/promises'
import { MAX_REPO_ICON_UPLOAD_BYTES } from '../../shared/repository/appearance/repo-icon'
import {
  openLocalRegularFile,
  readLocalFileBounded,
  readLocalFilePrefix
} from '../filesystem/local-file-io/local-regular-file-read'
import { joinWorktreeRelativePath } from '../runtime/files/paths/runtime-relative-paths'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  REPO_ICON_EXTENSIONS,
  repoIconChildFolderMode,
  repoIconLocationScore,
  repoIconNameScore,
  repoIconShapeScore,
  type RepoIconFolderMode
} from './repo-icon-scan-scoring'

export type RepoIconScanBudget = { maxDepth: number; maxEntries: number; timeMs: number }

export type RepoIconCandidate = { relativePath: string; score: number }

export const REPO_ICON_SCAN_BUDGET: RepoIconScanBudget = {
  maxDepth: 6,
  maxEntries: 20_000,
  timeMs: 400
}

export const MAX_REPO_ICON_CANDIDATE_BYTES = 2 * 1024 * 1024
// An SVG is stored as-is, so one over the stored cap can never win.
const MAX_SVG_CANDIDATE_BYTES = MAX_REPO_ICON_UPLOAD_BYTES
// Covers the PNG IHDR and an ICO directory of 255 entries.
const RASTER_HEAD_BYTES = 4096
// Kept beyond the winner so an undecodable file falls through to the next one.
const RANKED_CANDIDATE_LIMIT = 5

type ScanFolder = {
  relativePath: string
  depth: number
  // electron-builder's `build/` holds the full-size app icon, so it costs no depth.
  scoredDepth: number
  mode: RepoIconFolderMode
}

function ranksBefore(a: RepoIconCandidate, b: RepoIconCandidate): boolean {
  if (a.score !== b.score) {
    return a.score > b.score
  }
  if (a.relativePath.length !== b.relativePath.length) {
    return a.relativePath.length < b.relativePath.length
  }
  return a.relativePath < b.relativePath
}

function insertRanked(ranked: RepoIconCandidate[], candidate: RepoIconCandidate): void {
  const index = ranked.findIndex((entry) => ranksBefore(candidate, entry))
  ranked.splice(index === -1 ? ranked.length : index, 0, candidate)
  ranked.length = Math.min(ranked.length, RANKED_CANDIDATE_LIMIT)
}

async function readCandidateHead(filePath: string, extension: string): Promise<Buffer | null> {
  const limit = extension === 'svg' ? MAX_SVG_CANDIDATE_BYTES : MAX_REPO_ICON_CANDIDATE_BYTES
  const { handle, stats } = await openLocalRegularFile(filePath)
  try {
    if (stats.size > limit) {
      return null
    }
    return extension === 'svg'
      ? await readLocalFileBounded(handle, limit, stats.size)
      : await readLocalFilePrefix(handle, Math.min(stats.size, RASTER_HEAD_BYTES))
  } finally {
    await handle.close()
  }
}

async function scoreCandidate(
  rootPath: string,
  folder: ScanFolder,
  fileName: string
): Promise<RepoIconCandidate | null> {
  const dot = fileName.lastIndexOf('.')
  if (dot === -1) {
    return null
  }
  const extension = fileName.slice(dot + 1).toLowerCase()
  if (!REPO_ICON_EXTENSIONS.has(extension)) {
    return null
  }
  const parentName = folder.relativePath.slice(folder.relativePath.lastIndexOf('/') + 1)
  const nameScore = repoIconNameScore(parentName, fileName.slice(0, dot), extension, folder.mode)
  if (nameScore === null) {
    return null
  }
  const relativePath = folder.relativePath ? `${folder.relativePath}/${fileName}` : fileName
  let head: Buffer | null
  try {
    head = await readCandidateHead(joinWorktreeRelativePath(rootPath, relativePath), extension)
  } catch {
    return null
  }
  const shapeScore = head ? repoIconShapeScore(head, extension) : null
  if (shapeScore === null) {
    return null
  }
  return {
    relativePath,
    score:
      nameScore + repoIconLocationScore(folder.relativePath) + shapeScore - 4 * folder.scoredDepth
  }
}

// Best first; relative paths are `/`-separated on Windows too.
export async function scanRepoIconCandidates(
  rootPath: string,
  budget: RepoIconScanBudget = REPO_ICON_SCAN_BUDGET
): Promise<RepoIconCandidate[]> {
  const startedAt = performance.now()
  const queue: ScanFolder[] = [{ relativePath: '', depth: 0, scoredDepth: 0, mode: 'normal' }]
  const ranked: RepoIconCandidate[] = []
  let seen = 0
  walk: for (let next = 0; next < queue.length; next += 1) {
    const folder = queue[next]
    const folderPath = folder.relativePath
      ? joinWorktreeRelativePath(rootPath, folder.relativePath)
      : rootPath
    try {
      // Dirent types come from lstat semantics, so symlinks are neither followed nor scored.
      for await (const entry of await opendir(windowsFsPath(folderPath))) {
        seen += 1
        if (seen > budget.maxEntries || performance.now() - startedAt > budget.timeMs) {
          break walk
        }
        if (entry.isDirectory()) {
          const mode =
            folder.depth < budget.maxDepth ? repoIconChildFolderMode(entry.name, folder.mode) : null
          if (mode) {
            queue.push({
              relativePath: folder.relativePath
                ? `${folder.relativePath}/${entry.name}`
                : entry.name,
              depth: folder.depth + 1,
              scoredDepth: folder.scoredDepth + (mode === 'build' ? 0 : 1),
              mode
            })
          }
          continue
        }
        if (entry.isFile()) {
          const candidate = await scoreCandidate(rootPath, folder, entry.name)
          if (candidate) {
            insertRanked(ranked, candidate)
          }
        }
      }
    } catch {
      // Unreadable folder; keep walking the rest.
    }
  }
  return ranked
}
