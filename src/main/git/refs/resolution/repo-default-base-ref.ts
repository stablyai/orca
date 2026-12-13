import { readdir, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import {
  DEFAULT_BASE_REF_PROBES,
  readDefaultBaseRefViaExec,
  type GitExec
} from '../../../../shared/git/refs/git-default-base-ref'
import { readEffectiveLocalGitConfigSignature } from '../../remotes/effective-git-config-signature'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { withRepositoryGitCause } from '../../repository-git-cause'
import { findEnclosingGitDir } from '../../source-control/resolve-git-dir'
import {
  DIFF_STAMP_RACY_WRITE_MARGIN_MS,
  isSafeRefName,
  readWorkingTreeComponent
} from '../../source-control/input-stamps/worktree-diff-stamp'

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
const MAX_SYMREF_HOPS = 4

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

function isMissingEntryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Returns '-' only when the file is absent; rethrows I/O errors so callers treat the repo as unstampable. */
async function readTrimmedIfPresent(filePath: string): Promise<string> {
  try {
    return (await readFile(filePath, 'utf8')).trim()
  } catch (error) {
    if (isMissingEntryError(error)) {
      return '-'
    }
    throw error
  }
}

/** Follow `ref: <target>` symref chains so creating/deleting a custom target ref (e.g. origin/develop) changes the stamp. */
async function readLooseRefChainStamp(
  commonDir: string,
  initialRef: string
): Promise<string | null> {
  const chain: string[] = []
  let refName = initialRef
  const seen = new Set<string>()
  for (let hop = 0; hop <= MAX_SYMREF_HOPS; hop += 1) {
    if (!isSafeRefName(refName) || seen.has(refName)) {
      return null
    }
    seen.add(refName)
    const content = await readTrimmedIfPresent(path.join(commonDir, ...refName.split('/')))
    chain.push(`${refName}=${content}`)
    const target = content.match(/^ref:\s*(.+?)\s*$/)?.[1]
    if (!target) {
      return chain.join('|')
    }
    refName = target
  }
  return null
}

async function readReftableStamp(commonDir: string): Promise<string | null> {
  const reftableDir = path.join(commonDir, 'reftable')
  let dirExists = false
  try {
    dirExists = (await stat(reftableDir)).isDirectory()
  } catch (error) {
    if (isMissingEntryError(error)) {
      return '-'
    }
    throw error
  }
  if (!dirExists) {
    return '-'
  }
  const tablesList = await readTrimmedIfPresent(path.join(reftableDir, 'tables.list'))
  return tablesList === '-' ? null : tablesList
}

async function discoverLooseRemoteHeadRefs(commonDir: string): Promise<string[]> {
  const remotesDir = path.join(commonDir, 'refs', 'remotes')
  const found: string[] = []
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > 4) {
      return
    }
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (isMissingEntryError(error)) {
        return
      }
      throw error
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), `${prefix}/${entry.name}`, depth + 1)
      } else if (entry.name === 'HEAD' && prefix !== 'refs/remotes') {
        found.push(`${prefix}/HEAD`)
      }
    }
  }
  await walk(remotesDir, 'refs/remotes', 0)
  return found.sort()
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
  try {
    const located = await findEnclosingGitDir(options.cwd, {})
    if (!located) {
      return null
    }
    const { gitDir, commonDir } = located
    const discoveredRemoteHeads = await discoverLooseRemoteHeadRefs(commonDir)
    const probeRefs = Array.from(
      new Set([
        'refs/remotes/origin/HEAD',
        ...DEFAULT_BASE_REF_PROBES.map(({ ref }) => ref),
        ...discoveredRemoteHeads
      ])
    )
    const capturedAtMs = Date.now()
    const [headText, packedRefs, reftableStamp, configSignature, ...looseRefChains] =
      await Promise.all([
        readTrimmedIfPresent(path.join(gitDir, 'HEAD')),
        readWorkingTreeComponent(path.join(commonDir, 'packed-refs')),
        readReftableStamp(commonDir),
        readEffectiveLocalGitConfigSignature({ repoPath: options.cwd, connectionId: null }),
        ...probeRefs.map((ref) => readLooseRefChainStamp(commonDir, ref))
      ])
    if (
      configSignature === undefined ||
      reftableStamp === null ||
      looseRefChains.some((chain) => chain === null)
    ) {
      return null
    }
    // Reject racy packed-refs within the 2s timestamp bucket (updating a 40-hex OID keeps byte size identical).
    if (
      Number.isFinite(packedRefs.timestampMs) &&
      (packedRefs.timestampMs > capturedAtMs ||
        capturedAtMs - packedRefs.timestampMs < DIFF_STAMP_RACY_WRITE_MARGIN_MS)
    ) {
      return null
    }
    return JSON.stringify([
      commonDir,
      gitDir,
      headText,
      packedRefs.text,
      reftableStamp,
      configSignature,
      ...looseRefChains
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
