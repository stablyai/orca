import { readFile } from 'node:fs/promises'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { getDaemonPidPath } from './daemon-spawner'
import { daemonRuntimeDirFor, relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { macDaemonJobLabel } from '../executable-host/macos/macos-daemon-job-label'
import { releaseMacDaemonJob } from '../executable-host/macos/macos-daemon-job-state'
import {
  listMacDaemonJobVersions,
  listMacHandoverDaemonJobLabels,
  listMacRelayDaemonJobLabels,
  listMacRustDaemonJobLabels
} from '../executable-host/macos/macos-retired-daemon-jobs'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { listLiveDaemonProtocols } from './daemon-generation-liveness'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

const KNOWN_PROTOCOLS: readonly number[] = [PROTOCOL_VERSION, ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
const MAC_JOB_EXIT_WAIT_MS = 5_000

function profileRuntimeDirs(userDataPath: string): [string, string] {
  const runtimeDir = daemonRuntimeDirFor(userDataPath)
  return [runtimeDir, relayRuntimeDirFor(runtimeDir)]
}

async function liveDaemonProtocols(userDataPath: string) {
  const live: { dir: string; protocol: number; relay: boolean }[] = []
  const [primary, relay] = profileRuntimeDirs(userDataPath)
  for (const dir of [primary, relay]) {
    const protocols = await listLiveDaemonProtocols(dir, KNOWN_PROTOCOLS)
    if (protocols === null) {
      throw new Error('Could not verify which terminal daemons are running.')
    }
    for (const protocol of protocols) {
      live.push({ dir, protocol, relay: dir === relay })
    }
  }
  return live
}

export async function isLocalTerminalDaemonLive(userDataPath: string): Promise<boolean> {
  return (await liveDaemonProtocols(userDataPath)).length > 0
}

export class UnverifiedTerminalDaemonError extends Error {}

/** Pin confirmation to the observed generations, including replacements on the same socket. */
async function readLocalTerminalDaemons(userDataPath: string) {
  const live = await liveDaemonProtocols(userDataPath)
  return Promise.all(
    live.map(async ({ dir, protocol, relay }) => {
      const record = await readFile(getDaemonPidPath(dir, protocol), 'utf8')
        .then(parseDaemonPidFile)
        .catch(() => null)
      if (
        !record ||
        !Number.isSafeInteger(record.pid) ||
        record.pid <= 0 ||
        record.startedAtMs === null ||
        !record.launchNonce
      ) {
        throw new UnverifiedTerminalDaemonError('Missing terminal daemon identity.')
      }
      const { pid, startedAtMs, launchNonce } = record
      const target = JSON.stringify([relay, protocol, pid, startedAtMs, launchNonce])
      return { dir, protocol, relay, target, identity: { pid, startedAtMs, launchNonce } }
    })
  )
}

export async function listLocalTerminalDaemonTargets(userDataPath: string): Promise<string[]> {
  return (await readLocalTerminalDaemons(userDataPath)).map(({ target }) => target)
}

// The job is already stopped once its daemon exits (KeepAlive is off); boot it out so no label is left.
async function bootOutMacDaemonJobs(userDataPath: string): Promise<void> {
  const uid = process.getuid?.()
  const versions = await listMacDaemonJobVersions(userDataPath).catch(() => [])
  for (const version of versions) {
    const service = `gui/${uid}/${macDaemonJobLabel(userDataPath, version)}`
    await releaseMacDaemonJob(service, Date.now() + MAC_JOB_EXIT_WAIT_MS).catch(() => false)
  }
  const [handoverLabels, rustLabels, relayLabels] = await Promise.all([
    listMacHandoverDaemonJobLabels(userDataPath).catch(() => []),
    listMacRustDaemonJobLabels(userDataPath).catch(() => []),
    listMacRelayDaemonJobLabels(userDataPath).catch(() => [])
  ])
  for (const label of [...handoverLabels, ...rustLabels, ...relayLabels]) {
    await releaseMacDaemonJob(`gui/${uid}/${label}`, Date.now() + MAC_JOB_EXIT_WAIT_MS).catch(
      () => false
    )
  }
}

export async function stopLocalTerminalDaemons(
  userDataPath: string,
  approvedTargets: readonly string[],
  onPrimaryShutdown?: (protocol: number, identity: DaemonEndpointIdentity) => void
): Promise<void> {
  const live = await readLocalTerminalDaemons(userDataPath)
  if (live.some(({ target }) => !approvedTargets.includes(target))) {
    throw new Error('A different terminal daemon started. Review the uninstall plan again.')
  }
  for (const { dir, protocol, relay, identity } of live) {
    const { cleaned } = await cleanupDaemonForProtocol(dir, protocol, identity, {
      waitForProcessExit: true
    })
    if (cleaned && !relay) {
      onPrimaryShutdown?.(protocol, identity)
    }
  }
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath)
  }
  if (await isLocalTerminalDaemonLive(userDataPath)) {
    throw new Error('The terminal background process is still running.')
  }
}
