import type { Dirent } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  isClaudeSyncScratchDirectory,
  isCodexPluginStagingEntryName,
  isSkillStagingEntryName
} from '../filesystem/skill-transaction-staging-names'
import { createDirectoryReadAhead, type WalkOrder } from './skill-directory-read-ahead'

export const SKILL_FILE_NAME = 'SKILL.md'

function isWithinDepth(rootPath: string, childPath: string, maxDepth: number): boolean {
  const rel = relative(rootPath, childPath)
  if (!rel) {
    return true
  }
  // Why: `..cache` is a valid child name; only a real parent traversal escapes.
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return false
  }
  return rel.split(sep).length <= maxDepth
}

/** Codex's own walk skips hidden folders; stopping at a skill folder skips its references and scripts. */
export type SkillFileWalkOptions = {
  skipHiddenDirectories?: boolean
  stopAtSkillDirectories?: boolean
  /** Reject with SkillRootUnreadableError when the root fails to list for any reason but absence. */
  rejectUnreadableRoot?: boolean
  /** Another path to a skill folder this walk already listed; its SKILL.md is not returned again. */
  onRepeatedSkillFolder?: (dirPath: string, listedDirPath: string) => void
}

function entersDirectory(name: string, options: SkillFileWalkOptions): boolean {
  return (
    name !== SKILL_FILE_NAME &&
    !isSkillStagingEntryName(name) &&
    !isClaudeSyncScratchDirectory(name) &&
    !(options.skipHiddenDirectories && name.startsWith('.'))
  )
}

function holdsSkillFile(entries: readonly Dirent[]): boolean {
  return entries.some((entry) => entry.name === SKILL_FILE_NAME && !entry.isDirectory())
}

// Codex's own plugin cache root; only there do `plugin-install-*` folders mean a staging copy.
const CODEX_PLUGIN_CACHE_TAIL = ['.codex', 'plugins', 'cache']

function isCodexPluginCacheRoot(rootPath: string): boolean {
  const segments = rootPath.split(/[\\/]+/u).filter(Boolean)
  if (segments.length < CODEX_PLUGIN_CACHE_TAIL.length) {
    return false
  }
  return segments
    .slice(-CODEX_PLUGIN_CACHE_TAIL.length)
    .every((segment, index) => segment.toLowerCase() === CODEX_PLUGIN_CACHE_TAIL[index])
}

function isSkippedEntryName(name: string, rootPath: string, dirPath: string): boolean {
  if (isSkillStagingEntryName(name)) {
    return true
  }
  // Codex creates its staging folders directly under the plugin cache root; installed plugins
  // live deeper (cache/<plugin>/skills/<skill>) and may legitimately use a similar name.
  return (
    isCodexPluginStagingEntryName(name) &&
    relative(rootPath, dirPath) === '' &&
    isCodexPluginCacheRoot(rootPath)
  )
}

/** Entry indexes of the plain child directories a walk enters. */
function enteredChildIndexes(
  rootPath: string,
  maxDepth: number,
  dirPath: string,
  entries: readonly Dirent[],
  options: SkillFileWalkOptions
): number[] {
  if (options.stopAtSkillDirectories && holdsSkillFile(entries)) {
    return []
  }
  const indexes: number[] = []
  for (const [index, entry] of entries.entries()) {
    if (!entry.isDirectory() || !entersDirectory(entry.name, options)) {
      continue
    }
    // Directory entry names add one segment, so siblings share the depth verdict.
    if (!isWithinDepth(rootPath, join(dirPath, entry.name), maxDepth)) {
      return []
    }
    indexes.push(index)
  }
  return indexes
}

/** Abort prevents future filesystem work; dispatched readdir/realpath/stat calls cannot be cancelled and finish in libuv. */
export async function findSkillFiles(
  rootPath: string,
  maxDepth: number,
  signal?: AbortSignal,
  options: SkillFileWalkOptions = {}
): Promise<string[]> {
  const out: string[] = []
  const visitedDirectoryPaths = new Map<string, string>()
  const readAhead = createDirectoryReadAhead({
    signal,
    rejectUnreadableRoot: options.rejectUnreadableRoot,
    enteredChildIndexes: (dirPath, entries) =>
      enteredChildIndexes(rootPath, maxDepth, dirPath, entries, options)
  })
  async function visit(dirPath: string, order: WalkOrder): Promise<void> {
    // Reject on abort; a cached truncated listing would falsely report skills removed.
    signal?.throwIfAborted()
    const { resolvedPath: resolvedDirPath, entries } = await readAhead.claim(dirPath, order)
    const listedDirPath =
      resolvedDirPath === null ? undefined : visitedDirectoryPaths.get(resolvedDirPath)
    if (resolvedDirPath === null || listedDirPath !== undefined) {
      readAhead.drop(dirPath)
      if (listedDirPath !== undefined && entries && holdsSkillFile(entries)) {
        options.onRepeatedSkillFolder?.(dirPath, listedDirPath)
      }
      return
    }
    visitedDirectoryPaths.set(resolvedDirPath, dirPath)
    if (!entries) {
      return
    }
    const childIndexes = new Set(enteredChildIndexes(rootPath, maxDepth, dirPath, entries, options))
    const leaf = options.stopAtSkillDirectories === true && holdsSkillFile(entries)
    for (const [index, entry] of entries.entries()) {
      signal?.throwIfAborted()
      // Hide transaction siblings so in-flight skills cannot appear twice or be deleted again,
      // and Codex's leftover plugin staging copies under its plugin cache.
      if (isSkippedEntryName(entry.name, rootPath, dirPath)) {
        continue
      }
      const entryPath = join(dirPath, entry.name)
      if (entry.name === SKILL_FILE_NAME) {
        if (entry.isFile()) {
          out.push(entryPath)
          continue
        }
        if (entry.isSymbolicLink()) {
          try {
            if ((await stat(entryPath)).isFile()) {
              out.push(entryPath)
            }
          } catch {
            // Broken links are not valid skill files.
          }
        }
        continue
      }
      if (entry.isDirectory()) {
        if (childIndexes.has(index)) {
          await visit(entryPath, [...order, index])
        }
        continue
      }
      if (
        !leaf &&
        entry.isSymbolicLink() &&
        entersDirectory(entry.name, options) &&
        isWithinDepth(rootPath, entryPath, maxDepth)
      ) {
        // Follow provider directory links but guard realpaths against cycles.
        let linksToDirectory = false
        try {
          linksToDirectory = (await stat(entryPath)).isDirectory()
        } catch {
          // Broken links are not valid skill directories.
        }
        // Keep recursive visit outside broken-link catch so nested aborts cannot become successful truncated scans.
        if (linksToDirectory) {
          await visit(entryPath, [...order, index])
        }
      }
    }
  }
  await visit(rootPath, [])
  return out
}
