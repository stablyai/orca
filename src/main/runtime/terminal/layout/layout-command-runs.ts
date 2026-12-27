import {
  sleepLayoutCommandRun,
  startsPanes,
  runLayoutPaneStarts
} from '../recovery/layout-command-pane-starts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { isHibernationDoneRecord } from '#shared/agent-session/lifecycle/resume/hibernation-done-record'
import { isLaunchStarting } from '../launch/launch-evidence'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PaneStarter, RestoredPane, StartedPty } from '../recovery/restored-pane-start'
import type { WindowLayoutCommand, LayoutCommandRunOptions } from './runtime-layout-apply'
import type { PaneStartFacts } from '../surface/pane-start-facts'

export type LayoutCommandRunHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  isRemovingTabWorkspace(worktreeId: string, tabId: string): boolean
  getPaneStarter(): PaneStarter
  stopRequests: { has(ptyId: string): boolean; mark(ptyId: string): void }
  stopTerminals(command: WindowLayoutCommand, ptyIds: readonly string[]): boolean
  startPane(command: WindowLayoutCommand, pane: RestoredPane): Promise<StartedPty | null>
}

/** What a window layout command stops before its write and starts after it. */
export class LayoutCommandRuns {
  constructor(
    private readonly host: LayoutCommandRunHost,
    private readonly paneStarts: PaneStartFacts
  ) {}

  /** Starts and live pane moves must agree on whether a terminal is still running. */
  runFor(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    if (command.type === 'sleep') {
      return {
        live: {
          // A pending start or stop doesn't prove the previous terminal exited.
          isBindingLive: (_, ptyId) => {
            if (this.host.getPty(ptyId)?.connected) {
              return true
            }
            const verdict = this.host.getLivenessVerdict(ptyId)
            return verdict !== null && verdict.status !== 'exited'
          }
        },
        ...sleepLayoutCommandRun(command, this.paneStarts.startStatuses, (id) => {
          // An exit already spent its mark; a new one would make startPane drop the session it restores.
          if (this.host.getPty(id)?.connected) {
            this.host.stopRequests.mark(id)
          }
        })
      }
    }
    const movesPane = command.type === 'movePaneToTab'
    if (command.type === 'renameTabs' || (!movesPane && !startsPanes(command))) {
      return undefined
    }
    const { workspace: worktreeId } = command
    return {
      live: {
        // Why unverifiable counts as live: lost contact is never evidence the terminal ended; stop-requested PTYs are already ending (#73893).
        isBindingLive: (paneKey: string, ptyId: string) =>
          !this.host.stopRequests.has(ptyId) &&
          !this.paneStarts.startStatuses.peek(paneKey) &&
          (this.host.getPty(ptyId)?.connected === true ||
            this.host.getLivenessVerdict(ptyId)?.status === 'unverifiable'),
        holdsPaneStart: (workspace, tabId) => this.host.isRemovingTabWorkspace(workspace, tabId),
        hasLiveStart: (key) => this.host.getPaneStarter().hasLiveOrPendingStart(worktreeId, key),
        isStartConsumed: (paneKey: string, ptyId: string | undefined) => {
          const pane = parsePaneKey(paneKey)
          return pane !== null && this.host.getPaneStarter().isSpent({ worktreeId, ...pane }, ptyId)
        },
        // Why local only: a remote or SSH terminal may hold output this host never saw.
        retiresBinding: (paneKey: string, ptyId: string) => {
          const pty = this.host.getPty(ptyId)
          const record = this.host.getWorkspaceSession(command.workspace)
            ?.sleepingAgentSessionsByPaneKey?.[paneKey]
          return (
            (this.host.stopRequests.has(ptyId) &&
              !this.host.getPaneStarter().replacement(command.workspace, paneKey)) ||
            (pty?.connected === true &&
              pty.connectionId === null &&
              !isRemoteRuntimePtyId(ptyId) &&
              pty.lastOutputAt == null &&
              // An in-flight start already bound this pane; a repeat startPane must join it, not restart it.
              this.paneStarts.startStatuses.peek(paneKey)?.status !== 'starting' &&
              record !== undefined &&
              isHibernationDoneRecord(record) &&
              // Main's own launch of that agent, not yet printing, is its resume, not the shell it left.
              !isLaunchStarting(pty, record.agent))
          )
        }
      },
      stopBeforeWrite: (ptyIds) => this.host.stopTerminals(command, ptyIds),
      onEffects: (effects) =>
        runLayoutPaneStarts(
          command,
          effects,
          (pane) => this.host.startPane(command, pane),
          this.paneStarts.startStatuses
        )
    }
  }
}
