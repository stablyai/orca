import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../daemon/endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import { getDaemonEndpointFacts } from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'

const PROBE_CONCURRENCY = 8
const DAEMON_ARTIFACT_RE = /^daemon-v(\d+)\.(?:sock|pid)$/

type LazyProbeWaiter = { isLive: () => boolean }
type InFlightLazyRelayProbe = {
  promise: Promise<boolean>
  waiters: Set<LazyProbeWaiter>
}

const inFlightLazyRelayProbes = new Map<string, InFlightLazyRelayProbe>()

const hasAnyLiveLazyWaiter = (waiters: ReadonlySet<LazyProbeWaiter>): boolean =>
  [...waiters].some((active) => active.isLive())

async function probeUncoveredLazyRelaySockets(
  runtimeDir: string,
  coveredSockets: ReadonlySet<string>,
  hasLiveWaiter: () => boolean
): Promise<boolean> {
  if (!hasLiveWaiter()) {
    return false
  }
  const relayDir = join(runtimeDir, 'relay')
  const entries = await readdir(relayDir).catch(() => null)
  if (!entries?.length || !hasLiveWaiter()) {
    return false
  }
  const candidateVersions = new Set<number>()
  for (const name of entries) {
    const match = DAEMON_ARTIFACT_RE.exec(name)
    if (match) {
      candidateVersions.add(Number(match[1]))
    }
  }
  const uncoveredPaths = [...candidateVersions]
    .map((version) => getDaemonSocketPath(relayDir, version))
    .filter((socketPath) => !coveredSockets.has(socketPath))
  if (uncoveredPaths.length === 0) {
    return false
  }
  const probes = await mapWithConcurrency(uncoveredPaths, PROBE_CONCURRENCY, async (socketPath) =>
    hasLiveWaiter() ? !endpointIsProvenDead(await probeSocketConnect(socketPath)) : false
  )
  return probes.some(Boolean)
}

/** True when `<runtimeDir>/relay` contains any live listening daemon socket whose endpoint is uncovered. */
export async function hasUnadoptedLazyRelaySocket(
  clients: readonly DaemonClient[],
  waiter?: AbortSignal | (() => boolean)
): Promise<boolean> {
  const isLive = typeof waiter === 'function' ? waiter : waiter ? () => !waiter.aborted : () => true
  const runtimeDir =
    isLive() && (process.platform === 'darwin' || process.platform === 'linux')
      ? getDaemonEndpointFacts()?.runtimeDir
      : undefined
  if (!runtimeDir) {
    return false
  }
  const coveredSockets = new Set(
    clients
      .filter((c) => c.isConnected() && c.getDaemonIdentity()?.providerRelay === true)
      .map((c) => c.socketPath)
  )
  const key = `${runtimeDir}\0${[...coveredSockets].sort().join('\0')}`
  const probeWaiter: LazyProbeWaiter = { isLive }
  const existing = inFlightLazyRelayProbes.get(key)
  if (existing) {
    existing.waiters.add(probeWaiter)
    try {
      return await existing.promise
    } finally {
      existing.waiters.delete(probeWaiter)
    }
  }
  const waiters = new Set<LazyProbeWaiter>([probeWaiter])
  const entry: InFlightLazyRelayProbe = {
    waiters,
    promise: probeUncoveredLazyRelaySockets(runtimeDir, coveredSockets, () =>
      hasAnyLiveLazyWaiter(waiters)
    ).finally(() => {
      if (inFlightLazyRelayProbes.get(key) === entry) {
        inFlightLazyRelayProbes.delete(key)
      }
    })
  }
  inFlightLazyRelayProbes.set(key, entry)
  try {
    return await entry.promise
  } finally {
    waiters.delete(probeWaiter)
  }
}
