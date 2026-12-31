/** Reverify the displayed incarnation before restarting, since every hosted process will end. */
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonHostImage } from '../../executable-host/linux/daemon-host-image'
import {
  clearSeveredDaemon,
  getSeveredDaemon,
  isSameIncarnation,
  type SeveredDaemonController,
  type SeveredDaemonIncarnation,
  type SeveredDaemonRestartResult
} from './daemon-host-image-state'
import { getCurrentDaemonAdapter } from './daemon-provider-routing'
import { DaemonRestartConflictError, type RestartDaemonResult } from './daemon-restart-state'
import { restartDaemon } from './daemon-provider-restart'
import { getDaemonProvider } from './daemon-provider-state'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { getDaemonPidPath } from '../../launch/daemon-spawner'

type Dependencies = {
  inspect: () => ReturnType<typeof inspectDaemonHostImage>
  restart: (expectedDaemonPid: number) => Promise<RestartDaemonResult>
  /** Chat relays the daemon owns end with it too, so they count beside its sessions. */
  listSessions: () => Promise<{ sessions: { isAlive: boolean }[]; liveRelays: number }>
  /** Include local quarantine fallbacks in the restart impact count. */
  countFallbackSessions: () => number
}

const defaultDependencies: Dependencies = {
  inspect: () =>
    inspectDaemonHostImage(readDaemonPidRecord(getDaemonPidPath(getDaemonRuntimeDir()))),
  restart: (expectedDaemonPid) => restartDaemon({ expectedDaemonPid }),
  listSessions: async () => {
    const provider = getDaemonProvider()
    return provider
      ? getCurrentDaemonAdapter(provider).listSessionsAndRelays()
      : { sessions: [], liveRelays: 0 }
  },
  countFallbackSessions: () => {
    const provider = getDaemonProvider()
    return provider instanceof DegradedDaemonPtyProvider
      ? provider.getSessionIdsRoutedTo('fallback').length
      : 0
  }
}

export function createSeveredDaemonController(
  dependencies: Dependencies = defaultDependencies
): SeveredDaemonController {
  return {
    countLiveSessions: async () => {
      try {
        const { sessions, liveRelays } = await dependencies.listSessions()
        const daemonSessions = sessions.filter((session) => session.isAlive).length
        return daemonSessions + liveRelays + dependencies.countFallbackSessions()
      } catch {
        return null
      }
    },
    restart: async (expected) => restartVerifiedSeveredDaemon(expected, dependencies)
  }
}

async function restartVerifiedSeveredDaemon(
  expected: SeveredDaemonIncarnation,
  dependencies: Dependencies
): Promise<SeveredDaemonRestartResult> {
  const current = dependencies.inspect()
  if (current.verdict === 'unknown') {
    return { status: 'refused', reason: 'unverifiable' }
  }
  if (
    current.pid === null ||
    !current.linuxStartTicks ||
    !current.bootId ||
    !isSameIncarnation(
      { pid: current.pid, linuxStartTicks: current.linuxStartTicks, bootId: current.bootId },
      expected
    )
  ) {
    clearSeveredDaemon()
    return { status: 'refused', reason: 'replaced' }
  }
  const result = await dependencies.restart(expected.pid).catch((error: unknown) => {
    if (error instanceof DaemonRestartConflictError) {
      return null
    }
    throw error
  })
  if (result?.status !== 'restarted') {
    return { status: 'refused', reason: 'unverifiable' }
  }
  const severed = getSeveredDaemon()
  if (severed && isSameIncarnation(severed, expected)) {
    clearSeveredDaemon()
  }
  return { status: 'restarted', killedCount: result.killedCount }
}

export function hasSeveredDaemonBeenReplaced(
  pidPath: string,
  inspect: (pidPath: string) => ReturnType<typeof inspectDaemonHostImage> = (path) =>
    inspectDaemonHostImage(readDaemonPidRecord(path))
): boolean {
  const severed = getSeveredDaemon()
  if (!severed) {
    return true
  }
  const current = inspect(pidPath)
  if (
    current.verdict === 'unknown' ||
    current.verdict === 'severed' ||
    current.pid === null ||
    !current.linuxStartTicks ||
    !current.bootId ||
    isSameIncarnation(
      { pid: current.pid, linuxStartTicks: current.linuxStartTicks, bootId: current.bootId },
      severed
    )
  ) {
    return false
  }
  clearSeveredDaemon()
  return true
}
