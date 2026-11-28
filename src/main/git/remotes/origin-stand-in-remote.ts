import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { deriveOriginStandInRemoteName } from '../../../shared/git/remotes/git-remote-identity'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-route'
import { runCoalescedProbe, type CoalescedProbes } from './coalesced-probe'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { listCachedRemoteNames, type RemoteNameListingGitOptions } from './remote-name-listing'

const SIGNED_STAND_IN_CACHE_TTL_MS = 5 * 60_000
const STAND_IN_CACHE_MAX_ENTRIES = 512

type CachedOriginStandIn = {
  standIn: string | null
  configSignature: string
  expiresAt: number
}

const originStandInCache = new Map<string, CachedOriginStandIn>()
const originStandInInFlight: CoalescedProbes<string | null> = new Map()

function standInCacheKey(repoPath: string, effectiveWslDistro?: string): string {
  return `local:${effectiveWslDistro ?? 'host'}\0${repoPath}`
}

function pruneStandInCache(now: number): void {
  for (const [key, entry] of originStandInCache) {
    if (entry.expiresAt <= now) {
      originStandInCache.delete(key)
    }
  }
  while (originStandInCache.size > STAND_IN_CACHE_MAX_ENTRIES) {
    const oldestKey = originStandInCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    originStandInCache.delete(oldestKey)
  }
}

async function readOriginStandInRemoteName(
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: RemoteNameListingGitOptions
): Promise<string | null> {
  if (connectionId) {
    return null
  }
  const names = await listCachedRemoteNames(repoPath, connectionId, localGitOptions)
  if (!names?.some((name) => name !== 'origin' && name !== 'upstream')) {
    return null
  }
  const routed = routeLocalGitOptions({ cwd: repoPath, wslDistro: localGitOptions.wslDistro })
  const effectiveWslDistro = routed.wslDistro ?? wslDistroForCommand(repoPath) ?? undefined
  const configContext = {
    repoPath,
    connectionId: null,
    ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {})
  }
  const cacheKey = standInCacheKey(repoPath, effectiveWslDistro)
  const now = Date.now()
  pruneStandInCache(now)
  const configSignatureBefore = effectiveWslDistro
    ? undefined
    : await readLocalGitConfigSignature(configContext)
  const cached = originStandInCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    if (configSignatureBefore !== undefined && configSignatureBefore === cached.configSignature) {
      return cached.standIn
    }
    originStandInCache.delete(cacheKey)
  }

  // Key in-flight coalescing by observed signature so callers seeing newer config never join an older probe.
  const inFlightKey = `${cacheKey}\0${configSignatureBefore ?? ''}`
  return runCoalescedProbe(originStandInInFlight, inFlightKey, async (ownsKey) => {
    try {
      const { stdout } = await gitExecFileAsync(['remote', '-v'], {
        cwd: repoPath,
        timeout: REMOTE_URL_PROBE_TIMEOUT_MS,
        ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {}),
        ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
      })
      const standIn = deriveOriginStandInRemoteName(stdout)
      if (ownsKey() && configSignatureBefore !== undefined) {
        const configSignatureAfter = await readLocalGitConfigSignature(configContext)
        if (configSignatureAfter === configSignatureBefore) {
          const cachedAt = Date.now()
          originStandInCache.set(cacheKey, {
            standIn,
            configSignature: configSignatureAfter,
            expiresAt: cachedAt + SIGNED_STAND_IN_CACHE_TTL_MS
          })
          pruneStandInCache(cachedAt)
        }
      }
      return standIn
    } catch {
      return null
    }
  })
}

/** Origin's GitHub role falls to the remote project identity reads when origin is missing or a local path. */
export async function resolveOriginWithStandIn<T>(
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: RemoteNameListingGitOptions,
  resolveRemote: (remoteName: string) => Promise<T | null>
): Promise<T | null> {
  const origin = await resolveRemote('origin')
  if (origin !== null) {
    return origin
  }
  const standIn = await readOriginStandInRemoteName(repoPath, connectionId, localGitOptions)
  return standIn ? resolveRemote(standIn) : null
}
