import { takeRecentWorkspaceSwitchWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import { holdPaneForStoppedWslDistro } from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import {
  parseWslDistroHold,
  type WslDistroHoldState
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { FreshSpawnOptions } from '../startup/fresh-spawn-types'
import { holdPaneScreen, type HeldPaneSession } from './held-pane-screen'

/**
 * Whether a local restore may start a stopped WSL distro: only Start, or this pane's first mount
 * after the user's own switch to its workspace (once per switch, while recent). Anything else is
 * passive, so main holds it unless the distro runs. Never on a server, whose host decides.
 */
export function wslRestoreStartArgs(
  session: PaneSessionBase & Pick<ConnectPanePtySession, 'runtimeEnvironmentId'>,
  userAct: boolean
): { wslPassiveRestore?: true } {
  if (
    session.runtimeEnvironmentId ||
    userAct ||
    takeRecentWorkspaceSwitchWake(session.deps.worktreeId, `pane-restore:${session.cacheKey}`)
  ) {
    return {}
  }
  return { wslPassiveRestore: true }
}

type WslDistroStoppedHoldPaneSession = HeldPaneSession &
  Pick<ConnectPanePtySession, 'startFreshSpawn' | 'runtimeEnvironmentId'>

/**
 * A restored pane's fresh start, passive unless the user's own act brought it here: main holds it
 * while the distro is stopped, and the pane waits for Start, which runs it as the user's.
 */
export function passiveFreshStartOptions(
  session: WslDistroStoppedHoldPaneSession,
  start: () => Promise<unknown> = () => session.startFreshSpawn()
): FreshSpawnOptions {
  return wslRestoreStartArgs(session, false).wslPassiveRestore === true
    ? unaskedFreshStartOptions(session, start)
    : {}
}

/** Options of a fresh start no user act asked for now: a stopped distro holds it until Start. */
export function unaskedFreshStartOptions(
  session: WslDistroStoppedHoldPaneSession,
  start: () => Promise<unknown>
): FreshSpawnOptions {
  return {
    onPassiveWslHold: (message) => {
      const hold = parseWslDistroHold(message)
      if (hold) {
        holdForStoppedWslDistro(session, null, hold, start)
      }
      return hold !== null
    }
  }
}

/** Hold the pane read-only with its saved screen until the user's Start reconnects it. */
export function holdForStoppedWslDistro(
  session: WslDistroStoppedHoldPaneSession,
  /** The saved session whose screen paints while held; null for a fresh start, which has none. */
  sessionId: string | null,
  hold: { distro: string; state: WslDistroHoldState },
  reconnect: () => Promise<unknown>
): void {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> HELD FOR WSL ${hold.state} ${hold.distro}`)
  const screen = holdPaneScreen(session)
  const forget = holdPaneForStoppedWslDistro(session.cacheKey, {
    ...hold,
    release: async () => {
      if (screen.release()) {
        await reconnect()
      }
    }
  })
  session.waitTeardowns.push(forget)
  if (sessionId) {
    // The same read-only history read a newer-daemon hold paints, from this machine's daemon history.
    screen.paintSavedScreen(sessionId)
  }
}
