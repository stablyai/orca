import type { ParsedTerminalFileLink } from '../../../../../../shared/terminal/links/terminal-links'
import { toWorktreeRelativePath } from '../../../../../../shared/terminal/links/terminal-links'
import { isRemoteRuntimeFileOperation } from '@/runtime/files/runtime-file-routing'
import { joinPath } from '@/lib/path'
import {
  getTerminalFileContext,
  mapTerminalFilePath,
  terminalLinkWslDistro,
  type TerminalFileContext
} from '../../host-files/terminal-file-path-mapping'
import {
  getTerminalPathExistsCacheKey,
  getTerminalRepoMarkerCacheKey,
  readTerminalPathExistence,
  readTerminalPathExistenceIgnoringTtl,
  readTerminalPathExistenceOrExpiry,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'
import {
  fileLinkTargetExists,
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget,
  type FileLinkHost,
  type FileLinkPathExistence,
  type FileLinkTarget
} from './terminal-file-link-target'

type RepoRootCandidates = {
  workspaceRoot: FileLinkHost
  /** Each folder from the cwd up to, but not including, the workspace root, nearest first. */
  nested: { folder: FileLinkHost; gitMarker: FileLinkTarget }[]
}

// Why a file too: a submodule or a linked worktree has a `.git` file, a clone a `.git` folder.
function gitMarkerTarget(
  folderPath: string,
  fileContext: TerminalFileContext,
  runtimeEnvironmentId: string | null | undefined
): FileLinkTarget {
  const absolutePath = joinPath(folderPath, '.git')
  const isRemoteRuntimePath = isRemoteRuntimeFileOperation(fileContext, absolutePath)
  return {
    absolutePath,
    line: null,
    column: null,
    fileContext,
    isRemoteRuntimePath,
    cacheKey: getTerminalRepoMarkerCacheKey(
      getTerminalPathExistsCacheKey({
        absolutePath,
        connectionId: fileContext.connectionId,
        isRemoteRuntimePath,
        runtimeEnvironmentId
      })
    ),
    isKnownWorktreeRoot: false
  }
}

/** Null once the cwd leaves the workspace. */
function repoRootCandidates(host: FileLinkHost): RepoRootCandidates | null {
  const cwd =
    host.cwd &&
    mapTerminalFilePath(
      host.cwd,
      host.worktreePath,
      terminalLinkWslDistro(host.wslDistro, host.runtimeEnvironmentId)
    )
  const relative = cwd ? toWorktreeRelativePath(cwd, host.worktreePath) : null
  if (relative === null) {
    return null
  }
  const workspaceRoot = { ...host, cwd: host.worktreePath }
  const names = relative.split('/').filter(Boolean)
  if (names.length === 0) {
    return { workspaceRoot, nested: [] }
  }
  const fileContext = getTerminalFileContext(
    host.worktreeId,
    host.worktreePath,
    host.runtimeEnvironmentId
  )
  const nested = names.map((_, index) => {
    const folderPath = joinPath(host.worktreePath, names.slice(0, names.length - index).join('/'))
    return {
      folder: { ...host, cwd: folderPath },
      gitMarker: gitMarkerTarget(folderPath, fileContext, host.runtimeEnvironmentId)
    }
  })
  return { workspaceRoot, nested }
}

function cachedRepoRoot(
  candidates: RepoRootCandidates,
  cache: TerminalPathExistsCache | undefined
): FileLinkHost {
  const nested =
    cache &&
    candidates.nested.find(({ gitMarker }) =>
      readTerminalPathExistenceIgnoringTtl(cache, gitMarker.cacheKey)
    )
  return nested ? nested.folder : candidates.workspaceRoot
}

/**
 * Where repo-root paths (git diff headers) resolve: the root of the repository git ran in. That is the
 * nearest folder from the cwd up whose `.git` the host reported (a submodule, nested clone or linked
 * worktree inside the checkout), else the workspace root. Null once the cwd leaves the workspace.
 */
export function repoRootFileLinkHost(
  host: FileLinkHost,
  cache?: TerminalPathExistsCache
): FileLinkHost | null {
  const candidates = repoRootCandidates(host)
  return candidates && cachedRepoRoot(candidates, cache)
}

/** Whether the host has answered for every `.git` marker that decides the root; until then it is a guess. */
export function isRepoRootFileLinkHostKnown(
  host: FileLinkHost,
  cache?: TerminalPathExistsCache
): boolean {
  for (const { gitMarker } of repoRootCandidates(host)?.nested ?? []) {
    const exists = cache && readTerminalPathExistenceIgnoringTtl(cache, gitMarker.cacheKey)
    if (exists !== false) {
      return exists === true
    }
  }
  return true
}

/**
 * The hover's repo-root host: now when the cache knows it, else after one host request that asks for the
 * unknown `.git` markers together with `repoRootLinks` resolved from the workspace root, so only a cwd
 * inside a nested repository needs a second request.
 */
export function probeRepoRootFileLinkHost(
  host: FileLinkHost,
  repoRootLinks: readonly ParsedTerminalFileLink[],
  cache: TerminalPathExistsCache,
  pathExists: FileLinkPathExistence,
  terminalHandle?: string | null
): FileLinkHost | null | Promise<FileLinkHost | null> {
  const candidates = repoRootLinks.length > 0 ? repoRootCandidates(host) : null
  if (!candidates) {
    return null
  }
  if (candidates.nested.length === 0) {
    return candidates.workspaceRoot
  }
  // Why lazy: a cached answer needs no header, and the caller resolves headers from the host anyway.
  let rootTargets: FileLinkTarget[] | undefined
  const headerTargets = (): FileLinkTarget[] =>
    (rootTargets ??= repoRootLinks.flatMap((parsed) => {
      const target = resolveFileLinkTarget(parsed, candidates.workspaceRoot)
      return target && !target.isKnownWorktreeRoot && mayCheckFileLinkTargetUnprompted(target, host)
        ? [target]
        : []
    }))
  let recheckMissing: boolean | undefined
  const unknownMarkers: FileLinkTarget[] = []
  for (const { folder, gitMarker } of candidates.nested) {
    let exists = readTerminalPathExistenceOrExpiry(cache, gitMarker.cacheKey)
    if (exists === 'expired-missing') {
      // Why: a missing `.git` is asked again only with the header re-check the host gets anyway.
      recheckMissing ??= headerTargets().some(
        ({ cacheKey }) => readTerminalPathExistence(cache, cacheKey) === undefined
      )
      exists = recheckMissing ? undefined : false
    }
    if (exists) {
      if (unknownMarkers.length === 0) {
        return folder
      }
      break
    }
    if (exists === undefined) {
      unknownMarkers.push(gitMarker)
    }
  }
  if (unknownMarkers.length === 0) {
    return candidates.workspaceRoot
  }
  return Promise.allSettled(
    [...unknownMarkers, ...headerTargets()].map((target) =>
      fileLinkTargetExists(target, cache, pathExists, terminalHandle)
    )
  ).then(() => cachedRepoRoot(candidates, cache))
}
