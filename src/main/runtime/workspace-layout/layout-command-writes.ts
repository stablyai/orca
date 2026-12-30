import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { paneKeyOf } from '#shared/workspace-layout/workspace-layout-model'
import { recordingLayoutClose } from '../session-tabs/reopen/closed-tab-reopen'
import { rekeyMovedPaneOwners } from '../terminal/identity/moved-pane-owner-rekey'
import { awaitedChatTabCommand } from '../terminal/launch/awaited-agent-tab-placement'
import { LayoutCommandRuns } from '../terminal/layout/layout-command-runs'
import {
  applyWindowLayoutCommand,
  type LayoutCommandRunOptions,
  type RuntimeLayoutApplyRun,
  type WindowLayoutCommand,
  type WindowLayoutCommandFollowUps
} from '../terminal/layout/runtime-layout-apply'
import { wslBridgeOfflineSubjectOfPty } from '../../pty/host-env/spawn-cwd'
import { TabWorkspaceMoves, wholeTabMoveOf, type SavedTabReads } from './tab-workspace-moves'
import type { WorkspaceLayouts, WorkspaceLayoutsDeps } from './workspace-layouts-contract'

/** Writes a layout command to the partitions that hold its tab, and does what the change brings with it. */
export class LayoutCommandWrites {
  private readonly runs: LayoutCommandRuns
  private readonly followUps: WindowLayoutCommandFollowUps
  private readonly tabMoves: TabWorkspaceMoves

  constructor(
    private readonly deps: WorkspaceLayoutsDeps,
    private readonly answerLayoutWrite: WorkspaceLayouts['answerLayoutWrite'],
    layouts: SavedTabReads
  ) {
    this.runs = createLayoutCommandRuns(deps)
    this.followUps = createFollowUps(deps)
    this.tabMoves = new TabWorkspaceMoves(deps, layouts)
  }

  /** Main's chat queue and a client's own open both pass here; the marker lasts until a chat opens. */
  async applyPlacingAwaitedChat(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    if (
      command.type !== 'openAgentSessionTab' ||
      !this.deps.launches().awaitsAgentTab(command.workspace)
    ) {
      return this.applyWhenReady(command, run)
    }
    const saved = this.deps.sessions.getWorkspaceSessionForWorktree(command.workspace)
    const reply = await this.applyWhenReady(awaitedChatTabCommand(command, saved), run)
    if (reply.ok) {
      this.deps.launches().noteAgentTabOpened(command.workspace)
    }
    return reply
  }

  private async applyWhenReady(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    // Wait for live terminal placement before creating the first workspace surface.
    const placing = this.deps.queries().restoredTerminals.settledFor(command)
    const apply = (): Promise<LayoutApplyReply> => this.apply(command, run)
    return this.answerLayoutWrite(
      async () => {
        const ordered = () => this.deps.resume().inResumeRecordOrder(apply)
        if (
          command.type === 'restartPane' &&
          this.keepingOfflineBinding(command).type === 'restartPane'
        ) {
          return (await this.deps.restarts().restartCodexPane(command)) ?? ordered()
        }
        return changesWhatRuns(command)
          ? ordered()
          : // Only main-owned layouts keep a reopen stack.
            recordingLayoutClose(
              this.deps.tabEdits().closedTabReopenHost(),
              command,
              () => placing?.then(apply) ?? apply()
            )
      },
      'workspace' in command
        ? this.deps.browser.ownerWindowKeyForWorkspaceKey(command.workspace)
        : undefined
    )
  }

  private apply(
    requested: WindowLayoutCommand,
    run: RuntimeLayoutApplyRun | undefined
  ): Promise<LayoutApplyReply> {
    const command = this.keepingOfflineBinding(requested)
    const move = wholeTabMoveOf(command)
    if (move) {
      return this.tabMoves.apply(move, { ...this.runs.runFor(move), ...run }, (moving, moveRun) =>
        this.write(moving, moveRun)
      )
    }
    return this.write(
      command,
      this.forgettingClosedPanes(command, { ...this.runs.runFor(command), ...run })
    )
  }

  private forgettingClosedPanes(
    { type }: WindowLayoutCommand,
    run: LayoutCommandRunOptions
  ): LayoutCommandRunOptions {
    return type !== 'closeTabs' && type !== 'closePane'
      ? run
      : {
          ...run,
          onEffects: (effects, result) => {
            this.deps.records.paneStarts.forget(effects.closedPaneKeys)
            run.onEffects?.(effects, result)
          }
        }
  }

  private write(
    command: WindowLayoutCommand,
    run: LayoutCommandRunOptions
  ): Promise<LayoutApplyReply> {
    const { host, orchestration, sessions, restarts } = this.deps
    return applyWindowLayoutCommand(
      host.requireStore(),
      (worktreeId, tabId) =>
        tabId !== null
          ? sessions.sessionHostIdsOfTab(worktreeId, tabId)
          : [sessions.findSessionHostId(worktreeId) ?? []].flat(),
      command,
      {
        ...this.followUps,
        onPaneMoved: (move) => rekeyMovedPaneOwners({ orchestration, restarts: restarts() }, move)
      },
      run
    )
  }

  /** A Restart drops the pane's binding before its start, which an offline project always refuses. */
  private keepingOfflineBinding(command: WindowLayoutCommand): WindowLayoutCommand {
    if (command.type !== 'restartPane') {
      return command
    }
    const { workspace, paneKey } = command
    const pane = parsePaneKey(paneKey)
    return pane && wslBridgeOfflineSubjectOfPty(this.deps.host.requireStore(), workspace)
      ? { type: 'startPane', workspace, tabId: pane.tabId, paneKey }
      : command
  }
}

function changesWhatRuns(command: WindowLayoutCommand): boolean {
  return ['sleep', 'wake', 'restartPane'].includes(command.type)
}

function createLayoutCommandRuns({
  records,
  ptyHost,
  sessions,
  restoredPanes,
  stops
}: WorkspaceLayoutsDeps): LayoutCommandRuns {
  return new LayoutCommandRuns(
    {
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
      getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      isRemovingTabWorkspace: (worktreeId, tabId) =>
        sessions.isRemovingTabWorkspace(worktreeId, tabId),
      getPaneStarter: () => restoredPanes().paneStarter(),
      stopRequests: {
        has: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
        mark: (ptyId) => ptyHost.markPtyStopRequested(ptyId)
      },
      stopTerminals: (command, ptyIds) => stops().stopLayoutCommandTerminals(command, ptyIds),
      startPane: (command, pane) => restoredPanes().startLayoutCommandPane(command, pane)
    },
    records.paneStarts
  )
}

function createFollowUps({
  mainSurfaces,
  host,
  records,
  restarts
}: WorkspaceLayoutsDeps): WindowLayoutCommandFollowUps {
  return {
    isPaneReplacing: (...args) => restarts().isPaneReplacing(...args),
    pendingPaneMove: (...args) => restarts().pendingPaneMove(...args),
    /** A user's committed pane close retires the conversation it ended. A PTY-less close (host
     *  cleanup, a withdrawn launch) ends none; sleep and restart stop on purpose and keep theirs. */
    onUserPaneClose: (close, { stoppedPtys }, { alreadyClosed }) => {
      // A stale close removed nothing: the pane may live on in another tab or workspace.
      if (alreadyClosed) {
        return
      }
      const pty = stoppedPtys?.[0]
      if (pty && records.intentionalPtyStops.claimExit(pty.ptyId, pty.incarnationId).length > 0) {
        return
      }
      const paneKey = paneKeyOf(close.tabId, close.leafId)
      if (pty) {
        host.inputs.retireUserClosedPaneResume?.(paneKey)
      }
      // A terminal that died with an earlier run sends no exit to clear the pane's agent row.
      host.inputs.reconcileAgentStatusForEndedProcess?.([paneKey])
    },
    onTabNamed: (tabId, title) => {
      const panes = mainSurfaces.started?.panesOfTab(tabId) ?? []
      // Only a sole pane takes the tab's name; split panes keep their own launch titles and renames.
      const ptyId = panes.length === 1 ? panes[0]?.ptyId : null
      const pty = ptyId ? records.ptysById.get(ptyId) : undefined
      if (pty?.manualTitle !== undefined) {
        pty.manualTitle = title
      }
    }
  }
}
