import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { readEffectiveLocalGitConfigSignature } from './effective-git-config-signature'
import { runCoalescedProbe, type CoalescedProbes } from './coalesced-probe'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-route'
import { withRepositoryGitCause } from '../repository-git-cause'

export type RemoteNameListingGitOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

const SIGNED_REMOTE_NAME_LISTING_TTL_MS = 5 * 60_000
export const UNSIGNED_REMOTE_NAME_LISTING_TTL_MS = 30_000
const REMOTE_NAME_LISTING_CACHE_MAX_ENTRIES = 512

type CachedRemoteNames = {
  remotes: string[]
  expiresAt: number
  configSignature?: string
  /** When the read behind this listing ran Git, in read order; a read that ran earlier never replaces it. */
  readOrder: number
}

const remoteNameListingCache = new Map<string, CachedRemoteNames>()
const remoteNameListingInFlight: CoalescedProbes<string[] | null> = new Map()

/** @internal - exposed for tests only */
export function _resetRemoteNameListingCache(): void {
  remoteNameListingCache.clear()
  remoteNameListingInFlight.clear()
}

function parseRemoteNames(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function effectiveRemoteListingOptions(
  repoPath: string,
  localGitOptions: RemoteNameListingGitOptions = {}
): RemoteNameListingGitOptions {
  const routed = routeLocalGitOptions({
    cwd: repoPath,
    ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {})
  })
  const wslDistro = wslDistroForCommand(repoPath) ?? routed.wslDistro ?? undefined
  return {
    ...(wslDistro ? { wslDistro } : {}),
    ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
  }
}

function remoteNameListingCacheKey(
  repoPath: string,
  localGitOptions: RemoteNameListingGitOptions = {}
): string {
  return `local:${localGitOptions.wslDistro ?? 'host'}\0${normalizeRuntimePathForComparison(repoPath)}`
}

function pruneRemoteNameListingCache(now: number): void {
  for (const [key, entry] of remoteNameListingCache) {
    if (entry.expiresAt <= now) {
      remoteNameListingCache.delete(key)
    }
  }
  while (remoteNameListingCache.size > REMOTE_NAME_LISTING_CACHE_MAX_ENTRIES) {
    const oldestKey = remoteNameListingCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    remoteNameListingCache.delete(oldestKey)
  }
}

// Why a sequence, not the clock: a wall clock can step back and reverse two reads.
let lastReadOrder = 0
const nextReadOrder = (): number => ++lastReadOrder

// Reads at different admission tiers run side by side; a slower, older one must not undo a newer listing.
function hasNewerListing(cacheKey: string, readOrder: number): boolean {
  return (remoteNameListingCache.get(cacheKey)?.readOrder ?? 0) > readOrder
}

function listingGitConfigContext(
  repoPath: string,
  localGitOptions: RemoteNameListingGitOptions = {}
): { repoPath: string; connectionId: null; wslDistro?: string } {
  return {
    repoPath,
    connectionId: null,
    ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {})
  }
}

/** Cache repo/runtime names; failed or SSH-local reads return null so callers cannot infer a missing upstream. */
export async function listCachedRemoteNames(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: RemoteNameListingGitOptions = {}
): Promise<string[] | null> {
  if (connectionId) {
    return null
  }
  const effectiveOptions = effectiveRemoteListingOptions(repoPath, localGitOptions)
  const cacheKey = remoteNameListingCacheKey(repoPath, effectiveOptions)
  const now = Date.now()
  pruneRemoteNameListingCache(now)
  const cached = remoteNameListingCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    if (cached.configSignature !== undefined) {
      const currentSignature = await readEffectiveLocalGitConfigSignature(
        listingGitConfigContext(repoPath, effectiveOptions)
      )
      if (currentSignature === cached.configSignature) {
        return cached.remotes
      }
      remoteNameListingCache.delete(cacheKey)
    } else {
      return cached.remotes
    }
  }

  // Interactive callers never join a background-tier probe.
  const inFlightKey = `${cacheKey}\0${effectiveOptions.admissionTier ?? ''}`
  return runCoalescedProbe(remoteNameListingInFlight, inFlightKey, async (ownsKey) => {
    const configContext = listingGitConfigContext(repoPath, effectiveOptions)
    const configSignatureBefore = await readEffectiveLocalGitConfigSignature(configContext)
    // Ordered when Git starts, after admission: a read queued behind a newer one runs later and sees more.
    let readOrder = 0
    const listed = await listUncachedRemoteNames(repoPath, effectiveOptions, () => {
      readOrder = nextReadOrder()
    })
    if (listed === null) {
      return null
    }
    const { remotes, executedBinary } = listed
    readOrder ||= nextReadOrder()
    if (ownsKey()) {
      const configSignatureAfter = await readEffectiveLocalGitConfigSignature(
        configContext,
        executedBinary ? { gitExecutablePath: executedBinary } : undefined
      )
      const configSignature =
        configSignatureBefore !== undefined && configSignatureBefore === configSignatureAfter
          ? configSignatureAfter
          : undefined
      if (!hasNewerListing(cacheKey, readOrder)) {
        remoteNameListingCache.set(cacheKey, {
          remotes,
          expiresAt:
            Date.now() +
            (configSignature
              ? SIGNED_REMOTE_NAME_LISTING_TTL_MS
              : UNSIGNED_REMOTE_NAME_LISTING_TTL_MS),
          ...(configSignature ? { configSignature } : {}),
          readOrder
        })
        pruneRemoteNameListingCache(Date.now())
      }
    }
    return remotes
  })
}

/** Passive config-signed lookup only: returns verified remote names without spawning Git or serving unsigned TTLs. */
export async function readSignedCachedRemoteNames(
  repoPath: string,
  localGitOptions: RemoteNameListingGitOptions = {}
): Promise<{ remotes: string[] | null; configSignature: string | undefined }> {
  const effectiveOptions = effectiveRemoteListingOptions(repoPath, localGitOptions)
  const configSignature = await readEffectiveLocalGitConfigSignature(
    listingGitConfigContext(repoPath, effectiveOptions)
  )
  if (configSignature === undefined) {
    return { remotes: null, configSignature: undefined }
  }
  const cacheKey = remoteNameListingCacheKey(repoPath, effectiveOptions)
  const cached = remoteNameListingCache.get(cacheKey)
  if (
    cached &&
    cached.configSignature !== undefined &&
    cached.expiresAt > Date.now() &&
    cached.configSignature === configSignature
  ) {
    return { remotes: cached.remotes, configSignature }
  }
  return { remotes: null, configSignature }
}

/** Store freshly read remote names only when the host Git config signature stayed identical across the read. */
export async function rememberSignedRemoteNames(
  repoPath: string,
  remotes: string[],
  configSignatureBefore: string | undefined,
  localGitOptions: RemoteNameListingGitOptions = {},
  gitExecutablePath?: string
): Promise<void> {
  if (configSignatureBefore === undefined) {
    return
  }
  // The caller read under this signature before now; it still holds, so this listing is current.
  const readOrder = nextReadOrder()
  const effectiveOptions = effectiveRemoteListingOptions(repoPath, localGitOptions)
  const configSignatureAfter = await readEffectiveLocalGitConfigSignature(
    listingGitConfigContext(repoPath, effectiveOptions),
    gitExecutablePath ? { gitExecutablePath } : undefined
  )
  if (configSignatureAfter !== configSignatureBefore) {
    return
  }
  const cacheKey = remoteNameListingCacheKey(repoPath, effectiveOptions)
  const now = Date.now()
  remoteNameListingCache.set(cacheKey, {
    remotes,
    expiresAt: now + SIGNED_REMOTE_NAME_LISTING_TTL_MS,
    configSignature: configSignatureAfter,
    readOrder
  })
  pruneRemoteNameListingCache(now)
}

async function listUncachedRemoteNames(
  repoPath: string,
  localGitOptions: RemoteNameListingGitOptions = {},
  onGitStart?: () => void
): Promise<{ remotes: string[]; executedBinary: string | undefined } | null> {
  let executedBinary: string | undefined
  try {
    const { stdout } = await withRepositoryGitCause(
      repoPath,
      localGitOptions,
      { family: 'refs', reason: 'remote-probe', cache: 'miss' },
      () =>
        gitExecFileAsync(['remote'], {
          cwd: repoPath,
          timeout: REMOTE_URL_PROBE_TIMEOUT_MS,
          observeResolvedBinary: (binary) => {
            executedBinary = binary
          },
          ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {}),
          ...(localGitOptions.admissionTier
            ? { admissionTier: localGitOptions.admissionTier }
            : {}),
          ...(onGitStart ? { observeGitRuntime: onGitStart } : {})
        })
    )
    return { remotes: parseRemoteNames(stdout), executedBinary }
  } catch {
    return null
  }
}

/** Probe a named remote only when listing says it exists, or listing failed. */
export async function shouldProbeGitRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: RemoteNameListingGitOptions = {}
): Promise<boolean> {
  const remotes = await listCachedRemoteNames(repoPath, connectionId, localGitOptions)
  return remotes === null || remotes.includes(remoteName)
}

/** True only when this repo's fresh, config-signed listing is known empty; reads no Git and spawns nothing. */
export async function isRemoteListingKnownEmpty(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: RemoteNameListingGitOptions = {}
): Promise<boolean> {
  if (connectionId) {
    return false
  }
  const effectiveOptions = effectiveRemoteListingOptions(repoPath, localGitOptions)
  const cached = remoteNameListingCache.get(remoteNameListingCacheKey(repoPath, effectiveOptions))
  if (
    cached?.configSignature === undefined ||
    cached.expiresAt <= Date.now() ||
    cached.remotes.length > 0
  ) {
    return false
  }
  const current = await readEffectiveLocalGitConfigSignature(
    listingGitConfigContext(repoPath, effectiveOptions)
  )
  return current === cached.configSignature
}

/** True only when this repo's fresh, config-signed listing lacks the remote; reads no Git and spawns
 *  nothing, so a cold or unsigned listing (WSL, unreadable config) or an SSH repo says false. */
export async function isRemoteListedAbsent(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: RemoteNameListingGitOptions = {}
): Promise<boolean> {
  if (connectionId) {
    return false
  }
  const effectiveOptions = effectiveRemoteListingOptions(repoPath, localGitOptions)
  const cached = remoteNameListingCache.get(remoteNameListingCacheKey(repoPath, effectiveOptions))
  if (
    cached?.configSignature === undefined ||
    cached.expiresAt <= Date.now() ||
    cached.remotes.includes(remoteName)
  ) {
    return false
  }
  const current = await readEffectiveLocalGitConfigSignature(
    listingGitConfigContext(repoPath, effectiveOptions)
  )
  return current === cached.configSignature
}
