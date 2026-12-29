import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskSourceId } from '#shared/work-items/task-providers'
import type { TaskSourceHandler } from '#shared/work-items/task-source-handlers'
import { InvalidArgumentError } from '../../core'
import type { PluginTaskSourceEntry } from './task-source-plugin-query'

export type TaskSourceWorktreeHint = {
  repoId: string
  path: string
  hostId?: string | null
}

function isOnCallerHost(rowHostId: string | null | undefined, callerHostId: string): boolean {
  const effectiveRowHost = rowHostId ?? LOCAL_EXECUTION_HOST_ID
  const parsedCaller = parseExecutionHostId(callerHostId)
  if (parsedCaller?.kind === 'ssh') {
    return effectiveRowHost === callerHostId
  }
  return parseExecutionHostId(effectiveRowHost)?.kind !== 'ssh'
}

function normalizePathForMatch(rawPath: string): string {
  const unified = rawPath.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  const normalizedCandidate = normalizePathForMatch(candidate)
  const normalizedRoot = normalizePathForMatch(root)
  if (!normalizedRoot) {
    return false
  }
  return (
    normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}/`)
  )
}

function pickRepoForHost(matches: readonly Repo[], selector: string, hostId?: string): Repo {
  const callerHostId = hostId?.trim() || LOCAL_EXECUTION_HOST_ID
  const onCallerHost = matches.filter((repo) =>
    isOnCallerHost(getRepoExecutionHostId(repo), callerHostId)
  )
  if (onCallerHost.length === 1) {
    return onCallerHost[0]
  }
  if (onCallerHost.length > 1) {
    throw new InvalidArgumentError(
      `Multiple repositories match "${selector}". Pass a repository ID instead.`
    )
  }
  throw new InvalidArgumentError(
    `Repository "${selector}" is not on the current host (${callerHostId}). Pass a repository ID instead.`
  )
}

export function resolveRepoSelector(
  repos: readonly Repo[],
  selector: string,
  hostId?: string
): Repo {
  const trimmed = selector.trim()
  const byId = repos.find((repo) => repo.id === trimmed)
  if (byId) {
    return byId
  }
  const normalizedTarget = normalizePathForMatch(trimmed)
  const byPath = repos.filter((repo) => normalizePathForMatch(repo.path) === normalizedTarget)
  if (byPath.length > 0) {
    return pickRepoForHost(byPath, trimmed, hostId)
  }
  const lowered = trimmed.toLowerCase()
  const byName = repos.filter((repo) => repo.displayName.toLowerCase() === lowered)
  if (byName.length > 0) {
    return pickRepoForHost(byName, trimmed, hostId)
  }
  throw new InvalidArgumentError(`Repository not found: "${trimmed}".`)
}

export async function resolveScopedRepos(
  allRepos: Repo[],
  listWorktreeHints: () => Promise<TaskSourceWorktreeHint[]>,
  options: { repo?: string; cwd?: string; hostId?: string; allSources?: boolean }
): Promise<{ repos: Repo[]; scopedRepo?: Repo }> {
  if (options.repo) {
    const matched = resolveRepoSelector(allRepos, options.repo, options.hostId)
    return { repos: [matched], scopedRepo: matched }
  }
  if (!options.allSources && options.cwd) {
    const callerHostId = options.hostId?.trim() || LOCAL_EXECUTION_HOST_ID
    let bestRepo: Repo | undefined
    let bestLength = -1
    for (const repo of allRepos) {
      if (
        isOnCallerHost(getRepoExecutionHostId(repo), callerHostId) &&
        isPathInsideRoot(options.cwd, repo.path) &&
        repo.path.length > bestLength
      ) {
        bestRepo = repo
        bestLength = repo.path.length
      }
    }
    let worktrees: TaskSourceWorktreeHint[]
    try {
      worktrees = await listWorktreeHints()
    } catch (error) {
      if (bestRepo) {
        return { repos: [bestRepo], scopedRepo: bestRepo }
      }
      throw error
    }
    for (const wt of worktrees) {
      if (isPathInsideRoot(options.cwd, wt.path) && wt.path.length > bestLength) {
        const repo = allRepos.find((entry) => entry.id === wt.repoId)
        if (!repo) {
          continue
        }
        const hintHostId = wt.hostId ?? getRepoExecutionHostId(repo)
        if (!isOnCallerHost(hintHostId, callerHostId)) {
          continue
        }
        bestRepo = repo
        bestLength = wt.path.length
      }
    }
    if (bestRepo) {
      return { repos: [bestRepo], scopedRepo: bestRepo }
    }
  }
  return { repos: allRepos }
}

export function resolveRequestedSourceHandler(
  selector: string,
  allHandlers: readonly TaskSourceHandler[],
  pluginsByKey: ReadonlyMap<TaskSourceId, PluginTaskSourceEntry>
): TaskSourceHandler {
  const trimmed = selector.trim()
  const lowered = trimmed.toLowerCase()
  const exact = allHandlers.find((handler) => handler.id.toLowerCase() === lowered)
  if (exact) {
    return exact
  }
  const byPluginSourceId = allHandlers.filter((handler) => {
    const plugin = pluginsByKey.get(handler.id)
    return plugin?.pluginSourceId.toLowerCase() === lowered
  })
  if (byPluginSourceId.length === 1) {
    return byPluginSourceId[0]
  }
  const byLabel = allHandlers.filter((handler) => handler.label.toLowerCase() === lowered)
  if (byLabel.length === 1) {
    return byLabel[0]
  }
  if (byPluginSourceId.length > 1 || byLabel.length > 1) {
    const matches = (byPluginSourceId.length > 1 ? byPluginSourceId : byLabel)
      .map((handler) => handler.id)
      .join(', ')
    throw new InvalidArgumentError(
      `Task source "${trimmed}" is ambiguous (${matches}). Pass the full source ID.`
    )
  }
  const available = allHandlers.map((handler) => handler.id).join(', ')
  throw new InvalidArgumentError(
    `Unknown task source "${trimmed}". Available sources: ${available || 'none'}.`
  )
}
