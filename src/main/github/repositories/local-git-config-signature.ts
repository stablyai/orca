import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { routeLocalGitOptions } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import { isProvenOutsideGitRepository } from '../../git/source-control/resolve-git-dir'
import type { GitHubRepoContext } from './github-repository-identity'
import { parseIncludedConfigPaths } from './local-git-config-include-parser'
import {
  normalizeConfigPathKey,
  readConfigFileSignatureEntry,
  resolveRepoLocalGitConfigRoots,
  type ConfigFileStats
} from './local-git-config-signature-files'

type CachedConfigIncludes = ConfigFileStats & { paths: readonly string[]; onBranch: boolean }

// A dead mount can stall stat before the bounded Git probe; missing signatures use shorter cache lifetimes.
const CONFIG_SIGNATURE_DEADLINE_MS = 2_000
const NON_GIT_DEADLINE_MS = 250
const nonGitInFlight: CoalescedProbes<boolean> = new Map()
const localGitConfigSignatureInFlight: CoalescedProbes<string | undefined> = new Map()
const cachedConfigIncludes = new BoundedMap<string, CachedConfigIncludes>({ maxEntries: 64 })

/** Sign repo-local config (`config` + `config.worktree` + their includes); global config stays on consumer TTLs. */
export async function readLocalGitConfigSignature(
  context: GitHubRepoContext
): Promise<string | undefined> {
  if (!runsHostGit(context)) {
    return undefined
  }
  // Deadline only the caller: keep the in-flight read shared so a hung mount cannot accumulate more reads.
  return withDeadline(
    runCoalescedProbe(localGitConfigSignatureInFlight, context.repoPath, () =>
      readUncachedRepoLocalGitConfigSignature(context.repoPath)
    ),
    CONFIG_SIGNATURE_DEADLINE_MS
  )
}

/** Ask only after a missing signature: true means that Git cannot find a repository here either. */
export async function isNonGitHostDirectory(context: GitHubRepoContext): Promise<boolean> {
  if (!runsHostGit(context) || /^[\\/]{2}/.test(context.repoPath)) {
    return false
  }
  const outside = await withDeadline(
    runCoalescedProbe(nonGitInFlight, context.repoPath, () =>
      isProvenOutsideGitRepository(context.repoPath)
    ),
    NON_GIT_DEADLINE_MS
  )
  return outside === true
}

/** Remote runtimes have separate cache keys; these reads cover the host filesystem only. */
function runsHostGit(context: GitHubRepoContext): boolean {
  if (context.connectionId || context.wslDistro) {
    return false
  }
  const routeInput: { cwd: string; wslDistro?: string } = { cwd: context.repoPath }
  return !routeLocalGitOptions(routeInput).wslDistro && !wslDistroForCommand(context.repoPath)
}

function withDeadline<T>(read: Promise<T>, deadlineMs: number): Promise<T | undefined> {
  return new Promise((settle) => {
    const timer = setTimeout(() => settle(undefined), deadlineMs)
    if (typeof timer === 'object' && 'unref' in timer) {
      timer.unref()
    }
    void read.then(
      (signature) => {
        clearTimeout(timer)
        settle(signature)
      },
      () => {
        clearTimeout(timer)
        settle(undefined)
      }
    )
  })
}

async function readUncachedRepoLocalGitConfigSignature(
  repoPath: string
): Promise<string | undefined> {
  const roots = await resolveRepoLocalGitConfigRoots(repoPath)
  if (!roots) {
    return undefined
  }
  let branchRead: Promise<string> | undefined
  const readBranch = (): Promise<string> => {
    branchRead ??= readBranchSignature(roots.headPath)
    return branchRead
  }
  const visited = new Set<string>()
  const signatures = await Promise.all(
    roots.configPaths.map((configPath) => readConfigPathSignatures(configPath, readBranch, visited))
  )
  // Includes are walked concurrently, so a shared include lands under whichever parent reaches it first.
  return signatures.flat().sort().join('\0')
}

async function readConfigPathSignatures(
  configPath: string,
  readBranch: () => Promise<string>,
  visited = new Set<string>()
): Promise<string[]> {
  const visitKey = normalizeConfigPathKey(configPath)
  if (visited.has(visitKey)) {
    return []
  }
  visited.add(visitKey)

  const {
    signature: ownSignature,
    stats,
    contentText
  } = await readConfigFileSignatureEntry(configPath)
  if (!stats) {
    cachedConfigIncludes.delete(visitKey)
    return [ownSignature]
  }

  const parsed = await readParsedConfigIncludes(configPath, visitKey, stats, contentText)
  if (!parsed) {
    return [ownSignature]
  }

  const includedSignatures = await Promise.all(
    parsed.paths.map((includedPath) => readConfigPathSignatures(includedPath, readBranch, visited))
  )
  // HEAD contents distinguish branch switches even on filesystems with coarse timestamps.
  const branchSignature = parsed.onBranch ? [await readBranch()] : []
  return [ownSignature, ...branchSignature, ...includedSignatures.flat()]
}

async function readParsedConfigIncludes(
  configPath: string,
  cacheKey: string,
  stats: ConfigFileStats,
  prefetchedText: string | undefined
): Promise<{ paths: readonly string[]; onBranch: boolean } | null> {
  const cached = cachedConfigIncludes.get(cacheKey)
  if (
    cached &&
    cached.mtimeMs === stats.mtimeMs &&
    cached.ctimeMs === stats.ctimeMs &&
    cached.size === stats.size &&
    cached.ino === stats.ino &&
    cached.contentHash === stats.contentHash
  ) {
    return cached
  }
  let configText: string
  if (prefetchedText !== undefined) {
    configText = prefetchedText
  } else {
    try {
      configText = await readFile(configPath, 'utf8')
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null
      }
      throw error
    }
  }
  const parsed = parseIncludedConfigPaths(configText, dirname(configPath))
  cachedConfigIncludes.set(cacheKey, {
    ...stats,
    paths: parsed.paths,
    onBranch: parsed.onBranch
  })
  return parsed
}

async function readBranchSignature(headPath: string): Promise<string> {
  const head = await readFile(headPath, 'utf8')
  if (head.trim() === 'ref: refs/heads/.invalid') {
    throw new Error('Branch-dependent reftable config cannot be signed from loose HEAD')
  }
  // onbranch never matches detached HEAD, so commits there do not change effective config.
  return head.startsWith('ref:') ? head : 'detached'
}
