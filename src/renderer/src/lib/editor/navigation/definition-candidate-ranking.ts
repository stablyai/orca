import type { SearchFileResult } from '../../../../../shared/file-search/code-search-types'
import {
  isWindowsAbsolutePathLike,
  normalizeRelativePath
} from '../../../../../shared/file-access/cross-platform-path'
import {
  resolveGrammarForFile,
  type GrammarSpec,
  type LanguageFamilyId
} from './language-grammar-registry'

const IMPLEMENTATION_PENALTY_PATTERN =
  /(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|mocks?|stories)\/|\.(?:test|spec|stories|mock)\.[^/]+$/i
const TYPE_DECL_PENALTY_PATTERN = /\.d\.[^/]+$/i
const RIPGREP_GLOB_META_PATTERN = /[*?[\]{}!,\\]/

/** Returns an anchored ripgrep exclude pattern for a worktree-relative path, or undefined if it contains glob metacharacters (filtered in JS instead for Windows/POSIX safety). */
export function buildRipgrepExcludePattern(
  relativePath: string,
  worktreePath: string
): string | undefined {
  const normalized = normalizeRelativePath(relativePath, worktreePath)
  if (!normalized || RIPGREP_GLOB_META_PATTERN.test(normalized)) {
    return undefined
  }
  return `/${normalized}`
}

/** Compares two file paths across POSIX/Windows slash styles and Windows drive-letter casing. */
export function areSameFilePaths(a: string, b: string, worktreePath?: string): boolean {
  if (a === b) {
    return true
  }
  // Why: on POSIX a backslash is a file-name character; without a root, an absolute POSIX path still proves the style.
  const separatorRoot = worktreePath ?? [a, b].find((path) => path.startsWith('/'))
  const foldBackslashes = !separatorRoot || isWindowsAbsolutePathLike(separatorRoot)
  const normA = foldBackslashes ? a.replace(/\\/g, '/') : a
  const normB = foldBackslashes ? b.replace(/\\/g, '/') : b
  if (normA === normB) {
    return true
  }
  const caseInsensitive =
    /^[a-zA-Z]:/.test(worktreePath ?? '') || /^[a-zA-Z]:/.test(normA) || /^[a-zA-Z]:/.test(normB)
  return caseInsensitive && normA.toLowerCase() === normB.toLowerCase()
}

/** Scores cross-file candidate files so nearby implementation files rank ahead of tests and mocks. */
export function scoreCandidateFile(
  candidateRel: string,
  currentRel: string,
  symbolName: string
): number {
  let score = 0
  const candLower = candidateRel.toLowerCase()
  const symLower = symbolName.toLowerCase()
  const baseName = candLower.slice(candLower.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')

  if (baseName === symLower || baseName.replace(/[-_]/g, '') === symLower.replace(/[-_]/g, '')) {
    score += 40
  } else if (baseName.includes(symLower)) {
    score += 18
  }

  const curParts = currentRel.split('/').slice(0, -1)
  const candParts = candidateRel.split('/').slice(0, -1)
  let shared = 0
  while (
    shared < curParts.length &&
    shared < candParts.length &&
    curParts[shared] === candParts[shared]
  ) {
    shared += 1
  }
  score += shared * 10
  if (shared === curParts.length && shared === candParts.length) {
    score += 15
  }

  if (IMPLEMENTATION_PENALTY_PATTERN.test(candidateRel)) {
    score -= 35
  }
  if (TYPE_DECL_PENALTY_PATTERN.test(candidateRel)) {
    score -= 10
  }
  return score
}

export type TimedLruCache<V> = {
  get: (key: string) => V | undefined
  set: (key: string, value: V) => void
  clear: () => void
}

export function createTimedLruCache<V>(maxEntries: number, ttlMs: number): TimedLruCache<V> {
  const entries = new Map<string, { expiresAt: number; value: V }>()
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) {
        return undefined
      }
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      // Refresh recency for true LRU eviction order.
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value) {
      entries.delete(key)
      const now = Date.now()
      if (entries.size >= maxEntries) {
        for (const [candidateKey, candidate] of entries) {
          if (candidate.expiresAt <= now) {
            entries.delete(candidateKey)
          }
        }
      }
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey !== undefined) {
          entries.delete(oldestKey)
        }
      }
      entries.set(key, { expiresAt: now + ttlMs, value })
    },
    clear() {
      entries.clear()
    }
  }
}

export type RankedCrossFileCandidate = {
  filePath: string
  relativePath: string
  grammar: GrammarSpec
  score: number
}

/** Filters ripgrep results to same-family files (excluding the active file) and returns the top-ranked candidates. */
export function selectRankedCrossFileCandidates(
  files: readonly SearchFileResult[],
  currentFilePath: string,
  currentRelativePath: string,
  worktreePath: string,
  family: LanguageFamilyId,
  symbolName: string,
  maxCandidates: number
): RankedCrossFileCandidate[] {
  const normalizedCurrentRel = normalizeRelativePath(currentRelativePath, worktreePath)
  return files
    .map((file) => {
      const normalizedRel = normalizeRelativePath(file.relativePath, worktreePath)
      if (
        areSameFilePaths(normalizedRel, normalizedCurrentRel, worktreePath) ||
        areSameFilePaths(file.filePath, currentFilePath, worktreePath)
      ) {
        return null
      }
      const candidateGrammar = resolveGrammarForFile(normalizedRel)
      if (!candidateGrammar || candidateGrammar.family !== family) {
        return null
      }
      return {
        filePath: file.filePath,
        relativePath: normalizedRel,
        grammar: candidateGrammar,
        score: scoreCandidateFile(normalizedRel, normalizedCurrentRel, symbolName)
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCandidates)
}

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(concurrency, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await mapper(items[index])
      }
    })
  )
  return results
}
