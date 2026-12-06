import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import {
  DEFAULT_BASE_REF_PROBES,
  readDefaultBaseRefViaExec,
  type GitExec
} from '../../../../shared/git/refs/git-default-base-ref'
import { readLocalGitConfigSignature } from '../../../github/repositories/local-git-config-signature'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { withRepositoryGitCause } from '../../repository-git-cause'
import { resolveGitCommonDir, resolveGitDir } from '../../source-control/resolve-git-dir'
import { readFileStampComponent } from '../../source-control/input-stamps/worktree-diff-stamp'

export type LocalGitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
  /** Checked at admission; a bounded optional read refuses git that would start past its deadline. */
  canStart?: () => boolean
}

export type LocalDefaultBaseRefGitOptions = {
  cwd: string
  wslDistro?: string
  admissionTier?: GitAdmissionTier
  canStart?: () => boolean
}

export const DEFAULT_BASE_REF_PROBE_TIMEOUT_MS = 15_000
const DEFAULT_BASE_REF_CACHE_TTL_MS = 5 * 60_000
const DEFAULT_BASE_REF_CACHE_MAX_ENTRIES = 512

type CachedDefaultBaseRef = {
  value: string | null
  stamp: string
  expiresAt: number
}

const defaultBaseRefCache = new BoundedMap<string, CachedDefaultBaseRef>({
  maxEntries: DEFAULT_BASE_REF_CACHE_MAX_ENTRIES
})
const defaultBaseRefInFlight = new InFlightPromiseDedupe<string | null>()

/** @internal - exposed for tests only */
export function _resetDefaultBaseRefCache(): void {
  defaultBaseRefCache.clear()
  defaultBaseRefInFlight.clear()
}

export function gitExecOptions(
  cwd: string,
  options: LocalGitExecOptions = {}
): LocalDefaultBaseRefGitOptions {
  return {
    cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.canStart ? { canStart: options.canStart } : {})
  }
}

async function readTrimmedIfPresent(filePath: string): Promise<string> {
  try {
    return (await readFile(filePath, 'utf8')).trim()
  } catch {
    return '-'
  }
}

async function readDefaultBaseRefStamp(
  options: LocalDefaultBaseRefGitOptions
): Promise<string | null> {
  const routed = routeLocalGitOptions({
    cwd: options.cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
  })
  if (routed.wslDistro || wslDistroForCommand(options.cwd)) {
    return null
  }
  const hostPath = resolveWorktreeHostPath(options.cwd, {})
  if (!hostPath) {
    return null
  }
  try {
    const gitDir = await resolveGitDir(hostPath, {})
    const commonDir = await resolveGitCommonDir(gitDir)
    const refPaths = [
      path.join(commonDir, 'refs', 'remotes', 'origin', 'HEAD'),
      ...DEFAULT_BASE_REF_PROBES.map(({ ref }) => path.join(commonDir, ...ref.split('/')))
    ]
    const [headText, packedRefs, reftable, configSignature, ...looseRefs] = await Promise.all([
      readTrimmedIfPresent(path.join(gitDir, 'HEAD')),
      readFileStampComponent(path.join(commonDir, 'packed-refs')),
      readFileStampComponent(path.join(commonDir, 'reftable')),
      readLocalGitConfigSignature({ repoPath: options.cwd, connectionId: null }),
      ...refPaths.map(readTrimmedIfPresent)
    ])
    if (configSignature === undefined) {
      return null
    }
    return JSON.stringify([
      commonDir,
      gitDir,
      headText,
      packedRefs.text,
      reftable.text,
      configSignature,
      ...looseRefs
    ])
  } catch {
    return null
  }
}

function defaultBaseRefProbeExec(options: LocalDefaultBaseRefGitOptions): GitExec {
  return (argv) =>
    withRepositoryGitCause(
      options.cwd,
      options,
      { family: 'refs', reason: 'base-refresh', cache: 'uncached' },
      () => gitExecFileAsync(argv, { ...options, timeout: DEFAULT_BASE_REF_PROBE_TIMEOUT_MS })
    )
}

/** Rejects when Git fails or times out, so callers can tell that apart from no default base. */
export async function readDefaultBaseRefWithLocalGit(
  options: LocalDefaultBaseRefGitOptions
): Promise<string | null> {
  if (options.canStart) {
    return readDefaultBaseRefViaExec(defaultBaseRefProbeExec(options))
  }
  const stampBefore = await readDefaultBaseRefStamp(options)
  if (stampBefore === null) {
    return readDefaultBaseRefViaExec(defaultBaseRefProbeExec(options))
  }
  const cacheKey = `${options.wslDistro ?? 'host'}\0${options.cwd}`
  const cached = defaultBaseRefCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now() && cached.stamp === stampBefore) {
    return cached.value
  }
  const inFlightKey = `${cacheKey}\0${stampBefore}\0${options.admissionTier ?? ''}`
  return defaultBaseRefInFlight.run(inFlightKey, async () => {
    const value = await readDefaultBaseRefViaExec(defaultBaseRefProbeExec(options))
    if (value !== null && !value.startsWith('refs/heads/')) {
      const stampAfter = await readDefaultBaseRefStamp(options)
      if (stampAfter !== null && stampAfter === stampBefore) {
        defaultBaseRefCache.set(cacheKey, {
          value,
          stamp: stampAfter,
          expiresAt: Date.now() + DEFAULT_BASE_REF_CACHE_TTL_MS
        })
      }
    }
    return value
  })
}

export async function resolveDefaultBaseRefWithLocalGit(
  options: LocalDefaultBaseRefGitOptions
): Promise<string | null> {
  try {
    return await readDefaultBaseRefWithLocalGit(options)
  } catch {
    return null
  }
}

export function getDefaultBaseRefAsync(
  pathValue: string,
  options: LocalGitExecOptions = {}
): Promise<string | null> {
  return resolveDefaultBaseRefWithLocalGit(gitExecOptions(pathValue, options))
}
