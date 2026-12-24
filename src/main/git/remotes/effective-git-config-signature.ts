import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { GitHubRepoContext } from '../../github/repositories/github-repository-identity'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { parseIncludedConfigPaths } from '../../github/repositories/local-git-config-include-parser'
import {
  gitConfigEnvSignatureKey,
  normalizeConfigPathKey,
  readConfigFileSignatureEntry,
  resolveGlobalAndSystemGitConfigRoots,
  type ConfigHashMode,
  type ConfigFileStats
} from '../../github/repositories/local-git-config-signature-files'
import { runCoalescedProbe, type CoalescedProbes } from './coalesced-probe'

type CachedGlobalIncludes = ConfigFileStats & { paths: readonly string[]; onBranch: boolean }

const CONFIG_SIGNATURE_DEADLINE_MS = 2_000
const globalGitConfigSignatureInFlight: CoalescedProbes<string | undefined> = new Map()
const cachedGlobalIncludes = new BoundedMap<string, CachedGlobalIncludes>({ maxEntries: 64 })

/** Sign global/XDG/system protected Git config (for safe.directory policy revalidation and effective config). */
export async function readGlobalAndSystemGitConfigSignature(
  repoPath: string,
  knownLocation?: { gitDir: string },
  hashMode: ConfigHashMode = 'recent'
): Promise<string | undefined> {
  const inFlightKey = `${hashMode}\0${repoPath}\0${knownLocation?.gitDir ?? ''}\0${gitConfigEnvSignatureKey()}`
  return withDeadline(
    runCoalescedProbe(globalGitConfigSignatureInFlight, inFlightKey, () =>
      readUncachedGlobalAndSystemSignature(repoPath, knownLocation, hashMode)
    )
  )
}

/**
 * Sign repo-local + global/XDG/system Git config (including `insteadOf`, `init.defaultBranch`, and includes).
 * Delegates repo-local signing to `readLocalGitConfigSignature` so existing repo-local-only callers keep their TTL contract.
 */
export async function readEffectiveLocalGitConfigSignature(
  context: GitHubRepoContext,
  hashMode: ConfigHashMode = 'recent'
): Promise<string | undefined> {
  const localSig = await readLocalGitConfigSignature(context, hashMode)
  if (localSig === undefined) {
    return undefined
  }
  const globalSig = await readGlobalAndSystemGitConfigSignature(
    context.repoPath,
    undefined,
    hashMode
  )
  if (globalSig === undefined) {
    return undefined
  }
  return `${localSig}\0\0${globalSig}`
}

function withDeadline(read: Promise<string | undefined>): Promise<string | undefined> {
  return new Promise((settle) => {
    const timer = setTimeout(() => settle(undefined), CONFIG_SIGNATURE_DEADLINE_MS)
    timer.unref?.()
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

async function readUncachedGlobalAndSystemSignature(
  repoPath: string,
  knownLocation: { gitDir: string } | undefined,
  hashMode: ConfigHashMode
): Promise<string | undefined> {
  const roots = await resolveGlobalAndSystemGitConfigRoots(repoPath, knownLocation)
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
    roots.configPaths.map((configPath) =>
      readConfigTreeSignatures(configPath, readBranch, visited, hashMode)
    )
  )
  return [roots.envSignature, ...signatures.flat().sort()].join('\0')
}

async function readConfigTreeSignatures(
  configPath: string,
  readBranch: () => Promise<string>,
  visited: Set<string>,
  hashMode: ConfigHashMode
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
  } = await readConfigFileSignatureEntry(configPath, hashMode)
  if (!stats) {
    cachedGlobalIncludes.delete(visitKey)
    return [ownSignature]
  }
  const parsed = await readParsedIncludes(configPath, visitKey, stats, contentText)
  if (!parsed) {
    return [ownSignature]
  }
  const included = await Promise.all(
    parsed.paths.map((includedPath) =>
      readConfigTreeSignatures(includedPath, readBranch, visited, hashMode)
    )
  )
  const branchSig = parsed.onBranch ? [await readBranch()] : []
  return [ownSignature, ...branchSig, ...included.flat()]
}

async function readParsedIncludes(
  configPath: string,
  cacheKey: string,
  stats: ConfigFileStats,
  prefetchedText: string | undefined
): Promise<{ paths: readonly string[]; onBranch: boolean } | null> {
  const cached = cachedGlobalIncludes.get(cacheKey)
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
  cachedGlobalIncludes.set(cacheKey, { ...stats, paths: parsed.paths, onBranch: parsed.onBranch })
  return parsed
}

async function readBranchSignature(headPath: string): Promise<string> {
  const head = await readFile(headPath, 'utf8')
  if (head.trim() === 'ref: refs/heads/.invalid') {
    throw new Error('Branch-dependent reftable config cannot be signed from loose HEAD')
  }
  return head.startsWith('ref:') ? head : 'detached'
}
