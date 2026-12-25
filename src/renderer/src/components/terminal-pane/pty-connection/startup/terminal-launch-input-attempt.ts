import {
  createGitBashConsoleCapacityDetector,
  type GitBashConsoleCapacityDetector
} from '../../../../../../shared/terminal/pty/lifecycle/git-bash-console-capacity'
import type { WslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import { createPaneWslDistroNotFoundDetector } from '../lifecycle/pane-wsl-distro-not-found'
import type { PtyPaneStartup } from './pty-pane-startup'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type TerminalLaunchInputAttemptOwner = {
  readonly attempted: boolean
  record: () => void
  release: () => void
}

/** One launch keeps its observation while a remount transfers permission to record it. */
export class TerminalLaunchInputAttempt {
  private attempted = false
  private owner: object | null = null

  claim(): TerminalLaunchInputAttemptOwner {
    const owner = {}
    this.owner = owner
    const readAttempted = (): boolean => this.attempted
    return {
      get attempted() {
        return readAttempted()
      },
      record: () => {
        if (this.owner === owner) {
          this.attempted = true
        }
      },
      release: () => {
        if (this.owner === owner) {
          this.owner = null
        }
      }
    }
  }
}

export type ProcessExitState = {
  startup: PtyPaneStartup
  detector: GitBashConsoleCapacityDetector | undefined
  wslDistroNotFound: WslDistroNotFoundDetector | undefined
  inputAttempt: TerminalLaunchInputAttemptOwner
}

export type TerminalLaunchInputAttemptMembers = {
  pendingLaunchInputAttempt: TerminalLaunchInputAttemptOwner | null
  createProcessExitState: (startup: PtyPaneStartup) => ProcessExitState
  currentProcessExitState: ProcessExitState
  processExitStateByPtyId: Map<string, ProcessExitState>
  bindProcessExitState: (ptyId: string, rotatedPtyId?: string) => void
  noteTerminalInputForPty: (ptyId: string | null | undefined) => void
}

type TerminalLaunchInputAttemptSession = PaneSessionBase &
  TerminalLaunchInputAttemptMembers &
  Pick<
    ConnectPanePtySession,
    'isNativeWindowsConpty' | 'runtimeEnvironmentId' | 'projectRuntime' | 'paneStartup'
  >

export function installTerminalLaunchInputAttempt(
  session: TerminalLaunchInputAttemptSession
): void {
  session.pendingLaunchInputAttempt =
    session.deps.launchInputAttempt ?? new TerminalLaunchInputAttempt().claim()
  session.createProcessExitState = (startup: PtyPaneStartup): ProcessExitState => {
    session.pendingLaunchInputAttempt ??= new TerminalLaunchInputAttempt().claim()
    return {
      startup,
      detector:
        session.isNativeWindowsConpty && session.runtimeEnvironmentId === null
          ? createGitBashConsoleCapacityDetector()
          : undefined,
      wslDistroNotFound: createPaneWslDistroNotFoundDetector(session.projectRuntime),
      inputAttempt: session.pendingLaunchInputAttempt
    }
  }
  session.currentProcessExitState = session.createProcessExitState(session.paneStartup)
  session.processExitStateByPtyId = new Map<string, ProcessExitState>()
  session.bindProcessExitState = (ptyId: string, rotatedPtyId?: string): void => {
    const state: ProcessExitState | undefined = rotatedPtyId
      ? session.processExitStateByPtyId.get(rotatedPtyId)
      : session.currentProcessExitState
    if (!state) {
      return
    }
    session.processExitStateByPtyId.set(ptyId, state)
    if (state.inputAttempt === session.pendingLaunchInputAttempt) {
      session.pendingLaunchInputAttempt = null
    }
    if (rotatedPtyId && rotatedPtyId !== ptyId) {
      session.processExitStateByPtyId.delete(rotatedPtyId)
    }
  }
  session.noteTerminalInputForPty = (ptyId: string | null | undefined): void => {
    if (
      session.disposed ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport
    ) {
      return
    }
    const inputAttempt: TerminalLaunchInputAttemptOwner | null | undefined =
      ptyId === null || ptyId === undefined
        ? session.pendingLaunchInputAttempt
        : session.processExitStateByPtyId.get(ptyId)?.inputAttempt
    inputAttempt?.record()
  }
}
