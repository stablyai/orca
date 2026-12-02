import type {
  NewerDaemonHeldScreen,
  NewerDaemonReopenResult
} from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { coldRestorePayloadFromInfo } from '../../history/restoration/cold-restore-payload-cache'
import {
  classifyDaemonGeneration,
  listDaemonPidFileProtocols
} from '../../launch/daemon-generation-liveness'
import type { ProcessLivenessVerdict } from '../../endpoint/identity/daemon-incarnation-evidence-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { getDaemonHistoryDir, getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import { readFile, stat } from 'node:fs/promises'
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
let heldPids: ReadonlyMap<number, number> = new Map()
let tornPidFingerprints = new Map<number, string>()
let holdEpoch = 0
let reopenInFlight: Promise<NewerDaemonReopenResult> | null = null
let pruneInFlight: Promise<boolean> | null = null

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

async function pidFileFingerprint(pidPath: string): Promise<string | null> {
  try {
    const info = await stat(pidPath)
    return `${info.mtimeMs}:${info.size}`
  } catch {
    return null
  }
}

/** Holds restores for every live or unverifiable newer daemon in this profile's runtime dir. */
export async function discoverNewerProtocolHolds(runtimeDir: string): Promise<void> {
  const versions = listDaemonPidFileProtocols(runtimeDir).filter(
    (version) => version > PROTOCOL_VERSION
  )
  const verdicts = await Promise.all(
    versions.map((version) => classifyDaemonGeneration(runtimeDir, version))
  )
  holdEpoch++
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
  heldPids = new Map(
    heldProtocols.flatMap((version, index) => {
      const pid = records[index]?.pid
      return typeof pid === 'number' && Number.isInteger(pid) && pid > 0
        ? [[version, pid] as const]
        : []
    })
  )
  const torn = new Map<number, string>()
  await Promise.all(
    heldProtocols.map(async (version) => {
      if (!heldPids.has(version)) {
        const fp = await pidFileFingerprint(getDaemonPidPath(runtimeDir, version))
        if (fp !== null) {
          torn.set(version, fp)
        }
      }
    })
  )
  tornPidFingerprints = torn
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
 * Drops held newer generations only once proven exited (PID dead + classifier `'exited'`).
 * Live daemons with a known PID stay held via an in-kernel signal-0 check (zero socket connects,
 * and socket disappearance alone never releases a live daemon's hold).
 */
export async function pruneDeadNewerProtocolHolds(
  classify: (
    runtimeDir: string,
    protocolVersion: number
  ) => Promise<ProcessLivenessVerdict['status']> = classifyDaemonGeneration
): Promise<boolean> {
  if (heldProtocols.length === 0) {
    return false
  }
  const runtimeDir = heldRuntimeDir
  if (!runtimeDir) {
    return true
  }
  const run = async (): Promise<boolean> => {
    const startEpoch = holdEpoch
    const snapshot = heldProtocols
    if (snapshot.length === 0) {
      return false
    }
    const useFastLiveness = classify === classifyDaemonGeneration
    const verdicts = await mapWithConcurrency(snapshot, 8, async (version) => {
      if (useFastLiveness) {
        const pid = heldPids.get(version)
        if (pid !== undefined && isProcessAlive(pid)) {
          return 'live' as const
        }
        if (pid === undefined) {
          const prevFp = tornPidFingerprints.get(version)
          const currFp = await pidFileFingerprint(getDaemonPidPath(runtimeDir, version))
          if (prevFp !== undefined && currFp === prevFp) {
            return 'unverifiable' as const
          }
          const verdict = await classify(runtimeDir, version)
          if (verdict !== 'exited' && currFp !== null && holdEpoch === startEpoch) {
            tornPidFingerprints.set(version, currFp)
          }
          return verdict
        }
      }
      return classify(runtimeDir, version)
    })
    const dead = new Set(snapshot.filter((_, index) => verdicts[index] === 'exited'))
    if (dead.size > 0 && holdEpoch === startEpoch && heldRuntimeDir === runtimeDir) {
      heldProtocols = heldProtocols.filter((version) => !dead.has(version))
      if (heldInstances.size > 0) {
        const nextInstances = new Map(heldInstances)
        for (const version of dead) {
          nextInstances.delete(version)
        }
        heldInstances = nextInstances
      }
      if (heldPids.size > 0) {
        const nextPids = new Map(heldPids)
        for (const version of dead) {
          nextPids.delete(version)
        }
        heldPids = nextPids
      }
      for (const version of dead) {
        tornPidFingerprints.delete(version)
      }
    }
    return heldProtocols.length > 0
  }
  if (classify !== classifyDaemonGeneration) {
    return run()
  }
  if (pruneInFlight) {
    return pruneInFlight
  }
  const pending = run().finally(() => {
    if (pruneInFlight === pending) {
      pruneInFlight = null
    }
  })
  pruneInFlight = pending
  return pending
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
