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

/** True unless every daemon generation of this profile is proven gone; an unreadable one counts as live. */
export async function isLocalTerminalDaemonLive(userDataPath: string): Promise<boolean> {
  for (const dir of profileRuntimeDirs(userDataPath)) {
    const live = await listLiveDaemonProtocols(dir, KNOWN_PROTOCOLS)
    if (live === null || live.length > 0) {
      return true
    }
  }
  return false
}

// The job is already stopped once its daemon exits (KeepAlive is off); boot it out so no label is left.
async function bootOutMacDaemonJobs(userDataPath: string, deadlineAt = Infinity): Promise<void> {
  const uid = process.getuid?.()
  const versions = await listMacDaemonJobVersions(userDataPath).catch(() => [])
  for (const version of versions) {
    const service = `gui/${uid}/${macDaemonJobLabel(userDataPath, version)}`
    await releaseMacDaemonJob(
      service,
      Math.min(deadlineAt, Date.now() + MAC_JOB_EXIT_WAIT_MS)
    ).catch(() => false)
  }
  const [handoverLabels, rustLabels, relayLabels] = await Promise.all([
    listMacHandoverDaemonJobLabels(userDataPath).catch(() => []),
    listMacRustDaemonJobLabels(userDataPath).catch(() => []),
    listMacRelayDaemonJobLabels(userDataPath).catch(() => [])
  ])
  for (const label of [...handoverLabels, ...rustLabels, ...relayLabels]) {
    await releaseMacDaemonJob(
      `gui/${uid}/${label}`,
      Math.min(deadlineAt, Date.now() + MAC_JOB_EXIT_WAIT_MS)
    ).catch(() => false)
  }
}

export async function stopDesktopProfileTerminalDaemons(deadlineAt: number): Promise<void> {
  const { getCanonicalUserDataPath } =
    await import('../../persistence/loading-store/user-data-path')
  await stopLocalTerminalDaemons(getCanonicalUserDataPath(), deadlineAt)
}

/**
 * Ends every terminal daemon generation of this profile and the terminals it runs, through each
 * daemon's own shutdown request (verified pid kill when it cannot answer). Throws unless none is left.
 */
export async function stopLocalTerminalDaemons(
  userDataPath: string,
  deadlineAt?: number
): Promise<void> {
  const runtimeDirs = profileRuntimeDirs(userDataPath)
  const signal =
    deadlineAt === undefined ? undefined : AbortSignal.timeout(Math.max(0, deadlineAt - Date.now()))
  let firstError: unknown = null
  const listLive = (runtimeDir: string) =>
    listLiveDaemonProtocols(runtimeDir, KNOWN_PROTOCOLS, signal)
  await Promise.all(
    runtimeDirs.map(async (runtimeDir) => {
      const live = (await listLive(runtimeDir)) ?? KNOWN_PROTOCOLS
      await Promise.all(
        live.map(async (protocolVersion) => {
          signal?.throwIfAborted()
          const cleanup =
            deadlineAt === undefined
              ? cleanupDaemonForProtocol(runtimeDir, protocolVersion)
              : cleanupDaemonForProtocol(runtimeDir, protocolVersion, undefined, { deadlineAt })
          await cleanup.catch((error: unknown) => {
            firstError ??= error
          })
        })
      )
    })
  )
  if (process.platform === 'darwin') {
    await bootOutMacDaemonJobs(userDataPath, deadlineAt)
  }
  for (const runtimeDir of runtimeDirs) {
    const left = await listLive(runtimeDir)
    if (left === null || left.length > 0) {
      throw firstError instanceof Error
        ? firstError
        : new Error('The terminal background process is still running.')
    }
  }
}
