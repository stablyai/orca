import type { Stats } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  fromWindowsWslNameChars,
  isWslUncPath,
  joinWslUncGitPath
} from '#shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'
import { lstatBigInt } from '../../../filesystem/asar-transparent-fs'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'

const GUARD_CONCURRENCY = 16

type ItemInTheWay = { gitPath: string; isDirectory: boolean }

type RestoreDiscardRequest = {
  /** Every path the user asked to discard; naming a file exactly discards that file. */
  requestedPaths: readonly string[]
  /** Requested paths Git cleans recursively, which discards everything beneath them. */
  untrackedPaths: readonly string[]
}

export function parentGitPaths(gitPath: string): string[] {
  const parents: string[] = []
  for (let slash = gitPath.indexOf('/'); slash > 0; slash = gitPath.indexOf('/', slash + 1)) {
    parents.push(gitPath.slice(0, slash))
  }
  return parents
}

export function ignoreAbsence(error: unknown): undefined {
  if (!isDefinitiveAbsence(error)) {
    throw error
  }
  return undefined
}

export function worktreeHostPaths(
  worktreePath: string,
  options: GitRuntimeOptions
): { hostWorktree: string; toHostPath: (gitPath: string) => string } {
  const hostWorktree = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  return {
    hostWorktree,
    toHostPath: (gitPath) =>
      joinWslUncGitPath(hostWorktree, gitPath) ?? path.resolve(hostWorktree, gitPath)
  }
}

/** Git neither restores nor cleans through a symlinked folder, so a path under one opens another file. */
export async function isInRealFolders(
  gitPath: string,
  toHostPath: (gitPath: string) => string
): Promise<boolean> {
  for (const parent of parentGitPaths(gitPath)) {
    const stats = await lstatBigInt(toHostPath(parent)).catch(ignoreAbsence)
    if (!stats?.isDirectory()) {
      return false
    }
  }
  return true
}

/** Capture before Git status, so reset cannot make a later working-copy edit look staged-only. */
export async function captureDiscardWorktreeSnapshot(
  worktreePath: string,
  paths: readonly string[],
  options: GitRuntimeOptions
): Promise<(paths: readonly string[]) => Promise<string[]>> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  const signature = async (file: string): Promise<string | null> => {
    const stat = await lstatBigInt(toHostPath(gitReportedPath(file, worktreePath, options))).catch(
      ignoreAbsence
    )
    return stat ? `${stat.mode}:${fileStatSignature(stat)}` : null
  }
  const original = new Map<string, string | null>()
  await forEachWithConcurrency(paths, GUARD_CONCURRENCY, async (file) => {
    original.set(file, await signature(file))
  })
  return async (candidates) => {
    const changed = new Set<string>()
    await forEachWithConcurrency(candidates, GUARD_CONCURRENCY, async (file) => {
      const current = await signature(file)
      // A missing path has no edit to lose; restoring a file or symlink removes the folder that replaced it.
      if (
        current !== null &&
        current !== original.get(file) &&
        (await isInRealFolders(gitReportedPath(file, worktreePath, options), toHostPath))
      ) {
        changed.add(file)
      }
    })
    return candidates.filter((file) => changed.has(file))
  }
}

/** Git restore force-removes whatever occupies a tracked path or its parent folders, including ignored files, so refuse unless this discard removes all of it anyway. */
export function guardTrackedRestore(
  worktreePath: string,
  indexPaths: Iterable<string>,
  nonGitlinkPaths: ReadonlySet<string>,
  discard: RestoreDiscardRequest,
  options: GitRuntimeOptions
): () => Promise<boolean> {
  const { hostWorktree, toHostPath } = worktreeHostPaths(worktreePath, options)
  const toGitName = isWslUncPath(hostWorktree)
    ? fromWindowsWslNameChars
    : (name: string): string => name
  const files = [...indexPaths]
  const toGitPath = (file: string): string => gitReportedPath(file, worktreePath, options)
  const requestedFiles = new Set(discard.requestedPaths.map(toGitPath))
  const cleanedTrees = new Set(
    discard.untrackedPaths
      .map(toGitPath)
      .filter((file) => file.endsWith('/'))
      .map((file) => file.slice(0, -1))
  )

  const isDiscarded = (gitPath: string, isDirectory: boolean): boolean =>
    (!isDirectory && requestedFiles.has(gitPath)) ||
    [gitPath, ...parentGitPaths(gitPath)].some((candidate) => cleanedTrees.has(candidate))

  const holdsUndiscardedContent = async (gitDirectory: string): Promise<boolean> => {
    const entries = await readdir(toHostPath(gitDirectory), { withFileTypes: true }).catch(
      ignoreAbsence
    )
    for (const entry of entries ?? []) {
      const gitPath = `${gitDirectory}/${toGitName(entry.name)}`
      const isDirectory = entry.isDirectory()
      if (isDiscarded(gitPath, isDirectory)) {
        continue
      }
      if (!isDirectory || (await holdsUndiscardedContent(gitPath))) {
        return true
      }
    }
    return false
  }

  return async () => {
    // Sibling files share parent folders; look each one up once per restore.
    const parentStats = new Map<string, Stats | undefined>()
    const parents = new Set(files.flatMap(parentGitPaths))
    await forEachWithConcurrency([...parents], GUARD_CONCURRENCY, async (parent) => {
      parentStats.set(parent, await lstat(toHostPath(parent)).catch(ignoreAbsence))
    })

    const findItemInTheWay = async (file: string): Promise<ItemInTheWay | undefined> => {
      for (const parent of parentGitPaths(file)) {
        const stats = parentStats.get(parent)
        if (!stats) {
          return undefined
        }
        if (!stats.isDirectory()) {
          return { gitPath: parent, isDirectory: false }
        }
        // A stale file row can now match newly staged children through Git's prefix matching.
        if (requestedFiles.has(parent) && !requestedFiles.has(file)) {
          return { gitPath: parent, isDirectory: true }
        }
      }
      // Git restores a submodule into its own folder; only its parents can be in the way.
      if (!nonGitlinkPaths.has(file)) {
        return undefined
      }
      const stats = await lstat(toHostPath(file)).catch(ignoreAbsence)
      return stats?.isDirectory() ? { gitPath: file, isDirectory: true } : undefined
    }

    await forEachWithConcurrency(files, GUARD_CONCURRENCY, async (file) => {
      const item = await findItemInTheWay(file)
      if (
        item &&
        !isDiscarded(item.gitPath, item.isDirectory) &&
        (!item.isDirectory || (await holdsUndiscardedContent(item.gitPath)))
      ) {
        throw new Error(
          `Cannot restore "${file}" because "${item.gitPath}" is in the way. Move it, then try again.`
        )
      }
    })
    return true
  }
}
