import { AsyncLocalStorage } from 'node:async_hooks'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { isConfirmedNonGitHostDirectory } from '../../github/repositories/local-git-config-signature-files'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-route'
import { withRepositoryGitCause } from '../repository-git-cause'
import { runCoalescedProbe, type CoalescedProbes } from './coalesced-probe'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { isRemoteListedAbsent } from './remote-name-listing'
import { isStableMissingGitRemoteError } from './stable-missing-git-remote-error'

export type RemoteUrlProbeContext = {
  repoPath: string
  connectionId?: string | null
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

const SIGNED_REMOTE_URL_CACHE_TTL_MS = 5 * 60_000
const REMOTE_URL_CACHE_MAX_ENTRIES = 512

type CachedRemoteUrl =
  | { kind: 'url'; stdout: string; configSignature: string; expiresAt: number }
  | { kind: 'missing'; configSignature: string; expiresAt: number }

const remoteUrlCache = new Map<string, CachedRemoteUrl>()
const remoteUrlInFlight: CoalescedProbes<string> = new Map()

/** A shared read and the repo config signature taken before its Git read; undefined when unsigned. */
type SharedRemoteUrlRead = { configSignature: Promise<string | undefined>; url: Promise<string> }

type SharedRemoteUrlReads = { open: boolean; reads: Map<string, SharedRemoteUrlRead> }

const sharedRemoteUrlReads = new AsyncLocalStorage<SharedRemoteUrlReads>()

function resolveEffectiveContext(context: RemoteUrlProbeContext): RemoteUrlProbeContext {
  const routed = routeLocalGitOptions({ cwd: context.repoPath, wslDistro: context.wslDistro })
  const effectiveWslDistro = routed.wslDistro ?? wslDistroForCommand(context.repoPath) ?? undefined
  if (effectiveWslDistro === context.wslDistro) {
    return context
  }
  return { ...context, wslDistro: effectiveWslDistro }
}

function remoteUrlCacheKey(context: RemoteUrlProbeContext, remoteName: string): string {
  return `local:${context.wslDistro ?? 'host'}\0${normalizeRuntimePathForComparison(context.repoPath)}\0${remoteName}`
}

function pruneRemoteUrlCache(now: number): void {
  for (const [key, entry] of remoteUrlCache) {
    if (entry.expiresAt <= now) {
      remoteUrlCache.delete(key)
    }
  }
  while (remoteUrlCache.size > REMOTE_URL_CACHE_MAX_ENTRIES) {
    const oldestKey = remoteUrlCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    remoteUrlCache.delete(oldestKey)
  }
}

function missingRemoteError(remoteName: string): Error {
  return new Error(`error: No such remote '${remoteName}'`)
}

/** Reads each remote URL at most once while `work` runs, so a provider-by-provider scan shares one read. */
export async function withSharedRemoteUrlReads<T>(work: () => Promise<T>): Promise<T> {
  const scope: SharedRemoteUrlReads = { open: true, reads: new Map() }
  try {
    return await sharedRemoteUrlReads.run(scope, work)
  } finally {
    // Work scheduled from inside the scope must read fresh Git config later.
    scope.open = false
    scope.reads.clear()
  }
}

/** Reads a remote URL, or null for an SSH repo, which this process does not serve. Callers that cache
 *  the answer pass the config signature they took just before, so a shared read from older config is
 *  not reused under it. */
export async function readRemoteUrl(
  context: RemoteUrlProbeContext,
  remoteName: string,
  configSignature?: string
): Promise<string | null> {
  if (context.connectionId) {
    return null
  }
  const effective = resolveEffectiveContext(context)
  const effectiveSignature = effective.wslDistro ? undefined : configSignature
  const scope = sharedRemoteUrlReads.getStore()
  if (!scope?.open) {
    return readSignedRemoteUrl(effective, remoteName, effectiveSignature)
  }
  const key = [
    effective.wslDistro ?? '',
    effective.admissionTier ?? '',
    normalizeRuntimePathForComparison(effective.repoPath),
    remoteName
  ].join('\0')
  let read = scope.reads.get(key)
  if (
    read &&
    effectiveSignature !== undefined &&
    (await read.configSignature) !== effectiveSignature
  ) {
    read = undefined
  }
  if (!read) {
    // Unsigned callers sign the shared read too, so a later signed caller can trust it.
    const readSignature =
      effectiveSignature !== undefined
        ? Promise.resolve(effectiveSignature)
        : readLocalGitConfigSignature(effective)
    read = {
      configSignature: readSignature,
      url: readSignature.then((sig) => readSignedRemoteUrl(effective, remoteName, sig))
    }
    scope.reads.set(key, read)
  }
  return read.url
}

async function readSignedRemoteUrl(
  context: RemoteUrlProbeContext,
  remoteName: string,
  providedSignature?: string
): Promise<string> {
  const cacheKey = remoteUrlCacheKey(context, remoteName)
  const now = Date.now()
  pruneRemoteUrlCache(now)
  const configSignatureBefore = context.wslDistro
    ? undefined
    : (providedSignature ?? (await readLocalGitConfigSignature(context)))
  if (
    !context.wslDistro &&
    configSignatureBefore === undefined &&
    isConfirmedNonGitHostDirectory(context.repoPath)
  ) {
    throw new Error('fatal: not a git repository')
  }
  const cached = remoteUrlCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    if (configSignatureBefore !== undefined && configSignatureBefore === cached.configSignature) {
      if (cached.kind === 'missing') {
        throw missingRemoteError(remoteName)
      }
      return cached.stdout
    }
    remoteUrlCache.delete(cacheKey)
  }

  // Key in-flight coalescing by observed signature and admission tier so callers seeing newer config
  // or running interactively never join an older or background probe. Unsigned (WSL/UNC) reads
  // share only the in-flight probe; without a config signature a cached answer could go stale.
  const inFlightKey = `${cacheKey}\0${configSignatureBefore ?? ''}\0${context.admissionTier ?? ''}`
  const rememberIfCoherent = async (
    entry: { kind: 'url'; stdout: string } | { kind: 'missing' }
  ): Promise<void> => {
    if (configSignatureBefore === undefined) {
      return
    }
    const configSignature = await readLocalGitConfigSignature(context)
    if (configSignature !== configSignatureBefore) {
      return
    }
    const cachedAt = Date.now()
    remoteUrlCache.set(cacheKey, {
      ...entry,
      configSignature,
      expiresAt: cachedAt + SIGNED_REMOTE_URL_CACHE_TTL_MS
    })
    pruneRemoteUrlCache(cachedAt)
  }
  return runCoalescedProbe(remoteUrlInFlight, inFlightKey, async (ownsKey) => {
    try {
      const stdout = await readUncachedRemoteUrl(context, remoteName)
      if (ownsKey()) {
        await rememberIfCoherent({ kind: 'url', stdout })
      }
      return stdout
    } catch (error) {
      if (ownsKey() && isStableMissingGitRemoteError(error)) {
        await rememberIfCoherent({ kind: 'missing' })
      }
      throw error
    }
  })
}

async function readUncachedRemoteUrl(
  context: RemoteUrlProbeContext,
  remoteName: string
): Promise<string> {
  // A fresh listing signed by the unchanged repo config already answered; Git would say the same.
  if (
    await isRemoteListedAbsent(
      context.repoPath,
      remoteName,
      context.connectionId,
      context.wslDistro ? { wslDistro: context.wslDistro } : {}
    )
  ) {
    throw missingRemoteError(remoteName)
  }
  const { stdout } = await withRepositoryGitCause(
    context.repoPath,
    context,
    { family: 'refs', reason: 'remote-probe', cache: 'miss' },
    () =>
      gitExecFileAsync(['remote', 'get-url', remoteName], {
        cwd: context.repoPath,
        timeout: REMOTE_URL_PROBE_TIMEOUT_MS,
        ...(context.wslDistro ? { wslDistro: context.wslDistro } : {}),
        ...(context.admissionTier ? { admissionTier: context.admissionTier } : {})
      })
  )
  return stdout
}
