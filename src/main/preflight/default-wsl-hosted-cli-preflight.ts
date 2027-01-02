import { isCommandAvailable } from './preflight-command-exec'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import { prunePreflightWslCache } from '../wsl/discovery/preflight-wsl-cache'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import type {
  PreflightStatus,
  ProviderCliStatus
} from '#shared/rpc-contract/preflight/preflight-rpc-results'
import {
  probeGhAuthentication,
  probeGlabAuthentication,
  type HostedCliAuthResult
} from './hosted-cli-auth-probe'

type HostedCliCommand = 'gh' | 'glab'
type NativeHostedCliStatus = Pick<PreflightStatus, 'gh' | 'glab'>
type HostedCliFullEntry = { result: NativeHostedCliStatus; expiresAt: number }

const AUTH_PROBES = { gh: probeGhAuthentication, glab: probeGlabAuthentication } satisfies Record<
  HostedCliCommand,
  (probe: { wslTarget: WslPreflightTarget }) => Promise<HostedCliAuthResult>
>

// Cache per distro and CLI; a short TTL recovers unreachable distros whose failures appear as missing tooling.
// Shared by both caches: newest-wins precedence compares their expiries.
export const WSL_PREFLIGHT_CACHE_TTL_MS = 30_000
// Covers misses of the distro's full preflight entry only, which owns the answer whenever it is fresh.
// A full entry costs 5 wsl.exe launches plus host provider checks; one CLI alone needs 2.
const MAX_HOSTED_CLI_ONLY_ENTRIES = 32
const hostedCliOnlyCache = new Map<string, { status: ProviderCliStatus; expiresAt: number }>()
const hostedCliOnlyInFlight = new Map<string, Promise<ProviderCliStatus>>()
const latestHostedCliOnlyRun = new Map<string, number>()
let hostedCliOnlyRunCounter = 0
let hostedCliOnlyEpoch = 0

function hostedCliOnlyCacheKey(distro: string, command: HostedCliCommand): string {
  return JSON.stringify([distro, command])
}

/** @internal - cleared with the main preflight cache. */
export function _resetHostedCliOnlyCache(): void {
  hostedCliOnlyCache.clear()
  hostedCliOnlyInFlight.clear()
  latestHostedCliOnlyRun.clear()
  hostedCliOnlyEpoch += 1
}

async function probeHostedCliInDistro(
  command: HostedCliCommand,
  distro: string
): Promise<ProviderCliStatus> {
  // Same gate as the full entry: a background read never boots a stopped distro.
  await assertWslDistroRunningForExec(distro)
  const wslTarget = { distro }
  if (!(await isCommandAvailable(command, wslTarget))) {
    return { installed: false, authenticated: false }
  }
  let timedOut = false
  const authenticated = await AUTH_PROBES[command]({
    wslTarget,
    onWslAuthTimeout: () => {
      timedOut = true
    }
  })
  if (timedOut) {
    return { installed: true, authenticated: false, authTimedOut: true }
  }
  return typeof authenticated === 'boolean'
    ? { installed: true, authenticated }
    : { installed: true, ...authenticated }
}

function freshHostedCliOnlyEntry(cacheKey: string) {
  const entry = hostedCliOnlyCache.get(cacheKey)
  return entry && entry.expiresAt > Date.now() ? entry : undefined
}

/**
 * A hosted CLI in the default distro. The distro's full preflight entry answers while it is fresh and not
 * older than the CLI-only answer; re-running the full entry for one CLI would waste 3 launches.
 */
async function readHostedCliPreferringFullEntry(
  command: HostedCliCommand,
  distro: string,
  force: boolean,
  fullEntry: HostedCliFullEntry | undefined
): Promise<ProviderCliStatus> {
  const fullStatus = fullEntry?.result[command]
  const cacheKey = hostedCliOnlyCacheKey(distro, command)
  if (
    !force &&
    fullStatus &&
    fullEntry.expiresAt > Date.now() &&
    fullEntry.expiresAt >= (freshHostedCliOnlyEntry(cacheKey)?.expiresAt ?? 0)
  ) {
    return { ...fullStatus, fromWslCache: true }
  }
  return readHostedCliOnly(command, distro, force)
}

export async function readNativeAbsentHostedClisFromDefaultDistro(
  nativeStatus: NativeHostedCliStatus,
  nativeAbsent: Record<HostedCliCommand, boolean>,
  distro: string,
  force: boolean,
  fullEntry: HostedCliFullEntry | undefined
): Promise<NativeHostedCliStatus> {
  // A stopped distro is not booted for a background read; the next read asks again.
  const read = <C extends HostedCliCommand>(command: C): Promise<NativeHostedCliStatus[C]> =>
    nativeAbsent[command]
      ? readHostedCliPreferringFullEntry(command, distro, force, fullEntry).catch(
          () => nativeStatus[command]
        )
      : Promise.resolve(nativeStatus[command])
  const [gh, glab] = await Promise.all([read('gh'), read('glab')])
  return { gh, glab }
}

/** A hosted CLI in `distro`; rejects while the distro is stopped, and caches nothing for that. */
async function readHostedCliOnly(
  command: HostedCliCommand,
  distro: string,
  force: boolean
): Promise<ProviderCliStatus> {
  const cacheKey = hostedCliOnlyCacheKey(distro, command)
  if (!force) {
    const cached = freshHostedCliOnlyEntry(cacheKey)
    if (cached) {
      return { ...cached.status, fromWslCache: true }
    }
    const pending = hostedCliOnlyInFlight.get(cacheKey)
    if (pending) {
      return pending
    }
  }
  const runId = ++hostedCliOnlyRunCounter
  const epochAtStart = hostedCliOnlyEpoch
  latestHostedCliOnlyRun.set(cacheKey, runId)
  const run = probeHostedCliInDistro(command, distro)
  hostedCliOnlyInFlight.set(cacheKey, run)
  try {
    const status = await run
    // Superseded or reset probes answer their caller but cannot populate the cache.
    if (latestHostedCliOnlyRun.get(cacheKey) === runId && epochAtStart === hostedCliOnlyEpoch) {
      hostedCliOnlyCache.set(cacheKey, {
        status,
        expiresAt: Date.now() + WSL_PREFLIGHT_CACHE_TTL_MS
      })
      prunePreflightWslCache(
        hostedCliOnlyCache,
        latestHostedCliOnlyRun,
        Date.now(),
        MAX_HOSTED_CLI_ONLY_ENTRIES
      )
    }
    return status
  } finally {
    if (hostedCliOnlyInFlight.get(cacheKey) === run) {
      hostedCliOnlyInFlight.delete(cacheKey)
    }
  }
}
