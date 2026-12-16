import { readFile } from 'node:fs/promises'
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

/** Pin confirmation to the observed generations, including replacements on the same socket. */
export async function listLocalTerminalDaemonTargets(userDataPath: string): Promise<string[]> {
  const live = await liveDaemonProtocols(userDataPath)
  return Promise.all(
    live.map(async ({ dir, protocol, relay }) => {
      const record = parseDaemonPidFile(await readFile(getDaemonPidPath(dir, protocol), 'utf8'))
      if (!record || !Number.isSafeInteger(record.pid) || record.pid <= 0) {
        throw new Error('Could not verify the running terminal daemon.')
      }
      return JSON.stringify([relay, protocol, record.pid, record.startedAtMs, record.launchNonce])
    })
  )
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

/**
 * Ends every terminal daemon generation of this profile and the terminals it runs, through each
 * daemon's own shutdown request (verified pid kill when it cannot answer). Throws unless none is left.
 */
export async function stopLocalTerminalDaemons(userDataPath: string): Promise<void> {
  const runtimeDirs = profileRuntimeDirs(userDataPath)
  let firstError: unknown = null
  for (const runtimeDir of runtimeDirs) {
    const live = (await listLiveDaemonProtocols(runtimeDir, KNOWN_PROTOCOLS)) ?? KNOWN_PROTOCOLS
    for (const protocolVersion of live) {
      await cleanupDaemonForProtocol(runtimeDir, protocolVersion).catch((error: unknown) => {
        firstError ??= error
      })
    }
  }
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath)
  }
  for (const runtimeDir of runtimeDirs) {
    const left = await listLiveDaemonProtocols(runtimeDir, KNOWN_PROTOCOLS)
    if (left === null || left.length > 0) {
      throw firstError instanceof Error
        ? firstError
        : new Error('The terminal background process is still running.')
    }
  }
}
