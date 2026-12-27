/**
 * Whether the terminal daemon still runs a WSL session in a distro, mounted or not: after a
 * relaunch a hidden worktree's or headless tab's session is live in the daemon though no pane in
 * this app run has noted it, and orchestration, automations or mobile may wake its agent.
 */
import {
  getDaemonProvider,
  listLiveDaemonSessions
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import {
  getAllDaemonAdapters,
  type DaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { isWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { loadWslHookRelayManager } from './lazy-wsl-hook-relay'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'

/** 'unverifiable' when any daemon generation couldn't answer: the relay then stays. */
export type DaemonWslSessionVerdict = 'live' | 'none' | 'unverifiable'

function sessionDistro(session: SessionInfo): string | null {
  if (typeof session.wslDistro === 'string') {
    return session.wslDistro
  }
  // Older daemons omit the field; a session in a WSL folder still names its distro by its cwd.
  return session.wslDistro === undefined && session.cwd
    ? (parseWslUncPath(session.cwd)?.distro ?? null)
    : null
}

export function daemonWslSessionVerdict(
  sessions: readonly SessionInfo[] | null,
  distro: string
): DaemonWslSessionVerdict {
  if (!sessions) {
    return 'unverifiable'
  }
  const key = wslHookRelayStateKey(distro)
  return sessions.some((session) => {
    const named = sessionDistro(session)
    return session.isAlive && named !== null && wslHookRelayStateKey(named) === key
  })
    ? 'live'
    : 'none'
}

export async function readDaemonWslSessions(distro: string): Promise<DaemonWslSessionVerdict> {
  // No daemon: local terminals run in this process, and presence already counts them all.
  if (!getDaemonProvider()) {
    return 'none'
  }
  return daemonWslSessionVerdict(await listLiveDaemonSessions().catch(() => null), distro)
}

/** A surviving terminal can send hooks before its workspace is ever shown. */
export async function restoreDaemonWslHookRelays(provider: DaemonProvider): Promise<void> {
  const distros = new Map<string, string>()
  await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => {
      // A failed generation cannot disprove live sessions on the others.
      for (const session of await adapter.listSessions().catch(() => [])) {
        const distro = sessionDistro(session)?.trim()
        if (session.isAlive && session.state !== 'exiting' && distro) {
          distros.set(wslHookRelayStateKey(distro), distro)
        }
      }
    })
  )
  if (!distros.size || provider !== getDaemonProvider()) {
    return
  }
  const manager = await loadWslHookRelayManager()
  const startedAfter = performance.now()
  await Promise.all(
    [...distros.values()].map(async (distro) => {
      const running = await isWslDistroRunning(distro, { startedAfter })
      if (running && provider === getDaemonProvider()) {
        await manager.ensureForDistro(distro)
      }
    })
  )
}
