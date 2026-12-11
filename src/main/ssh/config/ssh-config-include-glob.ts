import type { posix, win32 } from 'node:path'
import { compareCodePoints } from '../../../shared/sidebar-list/sorting/text-order'

type PathApi = typeof posix | typeof win32

// Matches OpenSSH glob(3) limits so wide Include patterns cannot stall startup (#23715).
export const MAX_SSH_INCLUDE_GLOB_DIR_ENTRIES = 16_384
export const MAX_SSH_INCLUDE_GLOB_STAT_LIMIT = 2_048

export type BoundedGlobResult = {
  matches: string[]
  truncatedByLimit: boolean
}

export type BoundedGlobFs = {
  readDirNames: (dirPath: string) => string[] | null
  statIsDirectory: (entryPath: string) => boolean | null
}

function hasGlobMeta(segment: string): boolean {
  return /[*?[]/.test(segment)
}

function matchCharClass(
  pattern: string,
  openIndex: number,
  ch: string
): { matched: boolean; nextIndex: number } | null {
  let cursor = openIndex + 1
  if (cursor >= pattern.length) {
    return null
  }
  const negated = pattern[cursor] === '!'
  if (negated) {
    cursor += 1
  }
  let matched = false
  let first = true
  while (cursor < pattern.length) {
    if (pattern[cursor] === ']' && !first) {
      return { matched: negated ? !matched : matched, nextIndex: cursor + 1 }
    }
    first = false
    const startChar = pattern[cursor]
    if (cursor + 2 < pattern.length && pattern[cursor + 1] === '-' && pattern[cursor + 2] !== ']') {
      const endChar = pattern[cursor + 2]
      if (startChar <= ch && ch <= endChar) {
        matched = true
      }
      cursor += 3
    } else {
      if (startChar === ch) {
        matched = true
      }
      cursor += 1
    }
  }
  return null
}

/**
 * Linear-time iterative POSIX glob segment matcher (single restart point, no RegExp backtracking).
 * Consecutive `*` collapse to `*`, `?` matches any single character, and `[!...]` negates per POSIX.
 */
export function matchPosixGlobSegment(pattern: string, name: string): boolean {
  let pi = 0
  let ni = 0
  let starPi = -1
  let starNi = 0

  while (ni < name.length) {
    const pc = pi < pattern.length ? pattern[pi] : ''
    if (pc === '*') {
      while (pi < pattern.length && pattern[pi] === '*') {
        pi += 1
      }
      starPi = pi
      starNi = ni
      continue
    }
    if (pc === '?') {
      pi += 1
      ni += 1
      continue
    }
    if (pc === '[') {
      const cls = matchCharClass(pattern, pi, name[ni])
      if (cls !== null) {
        if (cls.matched) {
          pi = cls.nextIndex
          ni += 1
          continue
        }
      } else if (name[ni] === '[') {
        pi += 1
        ni += 1
        continue
      }
    } else if (pi < pattern.length && pc === name[ni]) {
      pi += 1
      ni += 1
      continue
    }

    if (starPi !== -1) {
      pi = starPi
      starNi += 1
      ni = starNi
      continue
    }
    return false
  }

  while (pi < pattern.length && pattern[pi] === '*') {
    pi += 1
  }
  return pi === pattern.length
}

function splitPatternRootAndSegments(
  absolutePattern: string,
  pathApi: PathApi
): { root: string; segments: string[]; trailingSlash: boolean } {
  const isWin = pathApi.sep === '\\'
  const trailingSlash = isWin ? /[\\/]$/.test(absolutePattern) : absolutePattern.endsWith('/')
  const parsed = pathApi.parse(absolutePattern)
  const root = parsed.root || pathApi.sep
  const remainder = absolutePattern.slice(root.length)
  const segments = remainder.split(isWin ? /[\\/]+/ : /\/+/).filter((segment) => segment.length > 0)
  return { root, segments, trailingSlash }
}

/**
 * Segment-by-segment bounded POSIX glob expansion matching OpenSSH Include semantics:
 * consecutive `*` stay single-segment, dotfiles require leading `.`, trailing `/` matches
 * directories only, and cumulative readdir/stat/match caps bound worst-case work.
 */
export function expandBoundedPosixGlob(
  absolutePattern: string,
  pathApi: PathApi,
  fsOps: BoundedGlobFs,
  limits: { maxDirEntries?: number; maxStats?: number; maxMatches?: number } = {}
): BoundedGlobResult {
  const maxDirEntries = limits.maxDirEntries ?? MAX_SSH_INCLUDE_GLOB_DIR_ENTRIES
  const maxStats = limits.maxStats ?? MAX_SSH_INCLUDE_GLOB_STAT_LIMIT
  const maxMatches = limits.maxMatches ?? MAX_SSH_INCLUDE_GLOB_STAT_LIMIT
  const { root, segments, trailingSlash } = splitPatternRootAndSegments(absolutePattern, pathApi)
  if (segments.length === 0) {
    return { matches: [], truncatedByLimit: false }
  }

  let visitedEntries = 0
  let statCount = 0
  let truncatedByLimit = false
  let currentDirs = [root]

  const checkDir = (candidate: string): boolean | null => {
    statCount += 1
    if (statCount > maxStats) {
      truncatedByLimit = true
      return null
    }
    return fsOps.statIsDirectory(candidate)
  }

  for (let segIndex = 0; segIndex < segments.length; segIndex += 1) {
    const segment = segments[segIndex]
    const isLast = segIndex === segments.length - 1
    const requireDir = !isLast || trailingSlash
    const nextPaths: string[] = []

    if (!hasGlobMeta(segment)) {
      for (const dir of currentDirs) {
        const candidate = pathApi.join(dir, segment)
        const isDir = checkDir(candidate)
        if (truncatedByLimit) {
          break
        }
        if (isDir === null || (requireDir && !isDir)) {
          continue
        }
        if (nextPaths.length >= maxMatches) {
          truncatedByLimit = true
          break
        }
        nextPaths.push(candidate)
      }
    } else {
      const allowDotfiles = segment.startsWith('.')
      for (const dir of currentDirs) {
        const names = fsOps.readDirNames(dir)
        if (!names) {
          continue
        }
        names.sort(compareCodePoints)
        for (const name of names) {
          visitedEntries += 1
          if (visitedEntries > maxDirEntries) {
            truncatedByLimit = true
            break
          }
          if (!allowDotfiles && name.startsWith('.')) {
            continue
          }
          if (!matchPosixGlobSegment(segment, name)) {
            continue
          }
          const candidate = pathApi.join(dir, name)
          if (requireDir) {
            const isDir = checkDir(candidate)
            if (truncatedByLimit) {
              break
            }
            if (!isDir) {
              continue
            }
          }
          if (nextPaths.length >= maxMatches) {
            truncatedByLimit = true
            break
          }
          nextPaths.push(candidate)
        }
        if (truncatedByLimit) {
          break
        }
      }
    }

    if (truncatedByLimit && !isLast) {
      // Never leak incomplete intermediate directory paths as final matches.
      return { matches: [], truncatedByLimit: true }
    }
    currentDirs = nextPaths
    if (currentDirs.length === 0) {
      break
    }
  }

  return {
    matches: currentDirs.sort(compareCodePoints),
    truncatedByLimit
  }
}
