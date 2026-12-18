import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isHibernationDoneRecord } from '../../../../shared/agent-session/lifecycle/resume/hibernation-done-record'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'
import {
  runLayoutPaneStarts,
  sleepLayoutCommandRun,
  startsPanes
} from '../recovery/layout-command-pane-starts'
import { OrcaRuntimeWithCreateTerminal } from './terminal-create'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { PaneStartStatuses } from '../surface/pane-start-statuses'

export abstract class OrcaRuntimeWithLayoutPaneStarts extends OrcaRuntimeWithCreateTerminal {
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>

  /** Main's starts into panes it already holds, published until each binds. */
  protected readonly paneStartStatuses = new PaneStartStatuses((paneKey) =>
    this.markPaneLiveTitlesDirty(paneKey)
  )

  /** Main's side of a client's startPane, wake or restartPane; undefined for any other command. */
  protected layoutCommandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    const sleepRun = sleepLayoutCommandRun(command, this.paneStartStatuses)
    if (sleepRun) {
      return sleepRun
    }
    if (command.type === 'renameTabs' || !startsPanes(command)) {
      return undefined
    }
    const { workspace } = command
    return {
      live: {
        // Why unverifiable counts as live: lost contact is never evidence the terminal ended.
        isBindingLive: (paneKey: string, ptyId: string) =>
          (this.ptysById.get(ptyId)?.connected === true ||
            this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status === 'unverifiable') &&
          !this.paneStartStatuses.peek(paneKey),
        isStartConsumed: (paneKey: string, ptyId: string | undefined) => {
          const pane = parsePaneKey(paneKey)
          return (
            pane !== null && this.paneStarter().isSpent({ worktreeId: workspace, ...pane }, ptyId)
          )
        },
        // Why local only: a remote or SSH terminal may hold output this host never saw.
        retiresBinding: (paneKey: string, ptyId: string) => {
          const pty = this.ptysById.get(ptyId)
          const record =
            this.getWorkspaceSessionForWorktree(workspace)?.sleepingAgentSessionsByPaneKey?.[
              paneKey
            ]
          return (
            pty?.connected === true &&
            pty.connectionId === null &&
            !isRemoteRuntimePtyId(ptyId) &&
            pty.lastOutputAt == null &&
            record !== undefined &&
            isHibernationDoneRecord(record)
          )
        }
      },
      stopBeforeWrite: (ptyIds, current) =>
        ptyIds.length === 1 && this.stopLayoutCommandTerminal(command, ptyIds[0]!, current),
      onEffects: (effects) => {
        for (const id of effects.stopPtyIds) {
          this.forgetRestoredPaneStart(id)
        }
        runLayoutPaneStarts(
          command,
          effects,
          (pane) => this.startLayoutCommandPane(command, pane),
          this.paneStartStatuses
        )
      }
    }
  }

  protected override notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void {
    super.notePtyEndedOnItsOwn(pty)

    this.paneStarter().noteEndedOnItsOwn(pty.ptyId)
  }
}
