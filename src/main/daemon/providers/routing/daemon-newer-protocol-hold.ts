import type {
  NewerDaemonHeldScreen,
  NewerDaemonReopenResult
} from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { coldRestorePayloadFromInfo } from '../../history/restoration/cold-restore-payload-cache'
import {
  classifyDaemonGeneration,
  listDaemonPidFileProtocols
} from '../../launch/daemon-generation-liveness'
import {
  endpointIsProvenDead,
  probeSocketConnect,
  type SocketProbeOutcome
} from '../../endpoint/publication/daemon-endpoint-probe'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { getDaemonHistoryDir, getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import { readFile } from 'node:fs/promises'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import { killStaleDaemon } from '../../launch/daemon-stale-kill'
import { HistoryReader } from '../../history/restoration/history-reader'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

let heldProtocols: readonly number[] = []
/** Where the held generations live, and each one's daemon start as its pid record named it at launch. */
let heldRuntimeDir: string | null = null
let heldInstances: ReadonlyMap<number, string> = new Map()
let holdEpoch = 0
let reopenInFlight: Promise<NewerDaemonReopenResult> | null = null

type PruneWaiter = { signal?: AbortSignal }
type InFlightPrune = {
  promise: Promise<boolean>
  waiters: Set<PruneWaiter>
}

let pruneInFlight: InFlightPrune | null = null

const hasLivePruneWaiter = (waiters: ReadonlySet<PruneWaiter>): boolean =>
  [...waiters].some((waiter) => !waiter.signal?.aborted)

/** Holds restores for every live or unverifiable newer daemon in this profile's runtime dir. */
export async function discoverNewerProtocolHolds(runtimeDir: string): Promise<void> {
  const versions = listDaemonPidFileProtocols(runtimeDir).filter(
    (version) => version > PROTOCOL_VERSION
  )
  const verdicts = await Promise.all(
    versions.map((version) => classifyDaemonGeneration(runtimeDir, version))
  )
  holdEpoch++
  pruneInFlight = null
  heldProtocols = versions.filter((_, index) => verdicts[index] !== 'exited')
  heldRuntimeDir = runtimeDir
  const records = await Promise.all(
    heldProtocols.map((version) =>
      readFile(getDaemonPidPath(runtimeDir, version), 'utf8').then(parseDaemonPidFile, () => null)
    )
  )
  heldInstances = new Map(
    heldProtocols.flatMap((version, index) => {
      const instance = records[index]?.launchNonce
      return instance ? [[version, instance] as const] : []
    })
  )
}

export function isHoldingForNewerProtocolDaemon(): boolean {
  return heldProtocols.length > 0
}

/** Newer daemon generations still held: none stopped by a reopen, none proven exited at launch. */
export function heldNewerDaemonGenerations(): {
  runtimeDir: string | null
  protocols: readonly number[]
  instances: ReadonlyMap<number, string>
} {
  return { runtimeDir: heldRuntimeDir, protocols: heldProtocols, instances: heldInstances }
}

/**
 * Drops held newer generations whose daemon socket is proven dead (ENOENT/ECONNREFUSED).
 * Listening or timed-out endpoints remain held; overlapping callers share one bounded sweep,
 * and aborting all callers stops queuing further probes.
 */
export async function pruneDeadNewerProtocolHolds(
  signal?: AbortSignal,
  probeEndpoint: (socketPath: string) => Promise<SocketProbeOutcome> = probeSocketConnect
): Promise<boolean> {
  if (heldProtocols.length === 0) {
    return false
  }
  const runtimeDir = heldRuntimeDir
  if (!runtimeDir || signal?.aborted) {
    return true
  }
  const runSweep = async (hasLiveWaiter: () => boolean): Promise<boolean> => {
    const startEpoch = holdEpoch
    const snapshot = heldProtocols
    if (snapshot.length === 0) {
      return false
    }
    const outcomes = await mapWithConcurrency(snapshot, 8, async (version) => {
      if (!hasLiveWaiter()) {
        return 'unknown' as const
      }
      return probeEndpoint(getDaemonSocketPath(runtimeDir, version)).catch(() => 'unknown' as const)
    })
    const dead = new Set(
      snapshot.filter((_, index) => endpointIsProvenDead(outcomes[index] ?? 'unknown'))
    )
    if (dead.size > 0 && holdEpoch === startEpoch && heldRuntimeDir === runtimeDir) {
      heldProtocols = heldProtocols.filter((version) => !dead.has(version))
      if (heldInstances.size > 0) {
        const nextInstances = new Map(heldInstances)
        for (const version of dead) {
          nextInstances.delete(version)
        }
        heldInstances = nextInstances
      }
    }
    return heldProtocols.length > 0
  }
  if (probeEndpoint !== probeSocketConnect) {
    const stillHeld = await runSweep(() => !signal?.aborted)
    return signal?.aborted ? true : stillHeld
  }
  const waiter: PruneWaiter = { signal }
  if (pruneInFlight) {
    const existing = pruneInFlight
    existing.waiters.add(waiter)
    try {
      const stillHeld = await existing.promise
      return signal?.aborted ? true : stillHeld
    } finally {
      existing.waiters.delete(waiter)
    }
  }
  const waiters = new Set<PruneWaiter>([waiter])
  const entry: InFlightPrune = {
    waiters,
    promise: runSweep(() => hasLivePruneWaiter(waiters)).finally(() => {
      if (pruneInFlight === entry) {
        pruneInFlight = null
      }
    })
  }
  pruneInFlight = entry
  try {
    const stillHeld = await entry.promise
    return signal?.aborted ? true : stillHeld
  } finally {
    waiters.delete(waiter)
  }
}

/** Read the held session's saved screen without spawning. */
export async function readNewerDaemonHeldScreen(
  sessionId: string,
  historyPath = getDaemonHistoryDir()
): Promise<NewerDaemonHeldScreen | null> {
  const restoreInfo = await new HistoryReader(historyPath)
    .detectColdRestore(sessionId)
    .catch(() => null)
  const payload = restoreInfo ? coldRestorePayloadFromInfo(restoreInfo) : null
  return payload ? { scrollback: payload.scrollback, cols: payload.cols, rows: payload.rows } : null
}

/** Signals only a verified daemon; confirmed only once the same classifier reads it exited. */
async function stopNewerProtocolDaemon(
  runtimeDir: string,
  protocolVersion: number
): Promise<boolean> {
  const verdict = await classifyDaemonGeneration(runtimeDir, protocolVersion)
  if (verdict !== 'live') {
    return verdict === 'exited'
  }
  const outcome = await killStaleDaemon(
    runtimeDir,
    getDaemonSocketPath(runtimeDir, protocolVersion),
    getDaemonTokenPath(runtimeDir, protocolVersion),
    protocolVersion
  )
  return (
    !outcome.liveOwnerSurvived &&
    (await classifyDaemonGeneration(runtimeDir, protocolVersion)) === 'exited'
  )
}

/** A newer daemon this app relays chats through; installed by its relay clients. */
let relayingChats: (protocolVersion: number) => boolean = () => false

export function installNewerDaemonRelayingCheck(check: typeof relayingChats): void {
  relayingChats = check
}

/** Generations a reopen is deciding on or stopping: no relay attaches there meanwhile. */
const stopping = new Set<number>()

export function newerDaemonStopping(protocolVersion: number): boolean {
  return stopping.has(protocolVersion)
}

/**
 * Release held terminals only after every newer daemon is confirmed exited; this build cannot use
 * their terminal RPCs. One this app relays chats through stays (and its terminals stay held):
 * stopping it would end those chats' agents.
 */
export function reopenNewerDaemonTerminals(
  runtimeDir = getDaemonRuntimeDir()
): Promise<NewerDaemonReopenResult> {
  // Cleared on the stored promise: a pass that never awaits (every daemon relaying) must not stay cached.
  reopenInFlight ??= (async () => {
    const remaining: number[] = []
    for (const protocolVersion of heldProtocols) {
      // Fenced before the check: an attach can't slip in while the stop inspects the process.
      stopping.add(protocolVersion)
      try {
        if (
          relayingChats(protocolVersion) ||
          !(await stopNewerProtocolDaemon(runtimeDir, protocolVersion))
        ) {
          remaining.push(protocolVersion)
        }
      } finally {
        stopping.delete(protocolVersion)
      }
    }
    heldProtocols = remaining
    return { reopened: remaining.length === 0 }
  })().finally(() => {
    reopenInFlight = null
  })
  return reopenInFlight
}
