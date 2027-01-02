import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { detectAgentStatusFromTitle } from '#shared/agent-status/title/agent-title-status'
import { resolveTerminalTitlePolicyAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import { FOREGROUND_COMMAND_READS } from '#shared/terminal/pty/foreground/foreground-command-settle'
import { isUserQuitExitStatus } from '#shared/terminal/shell/user-quit-exit-status'
import { titleAfterConfirmedShell } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-title-reset'
import { recordLaunchExitCode } from '../launch/launch-evidence'
import type { PtyOutputIngestionDeps } from './pty-output-ingestion-contract'
import { ShellCommandMarks } from './shell-command-marks'

// The finish fires before the prompt draws, whose commands (a git status, starship) lead the group until it has.
const SHELL_RETURN_READ_DELAYS_MS = [
  FOREGROUND_COMMAND_READS.settleMs,
  ...FOREGROUND_COMMAND_READS.retryDelaysMs
]

/** The shell is back in front: whatever ran before it, an agent included, has ended. */
export class ShellCommandFinishes {
  readonly marks: ShellCommandMarks

  constructor(private readonly deps: PtyOutputIngestionDeps) {
    const { records, agents } = deps
    this.marks = new ShellCommandMarks({
      getPty: (ptyId) => records.ptysById.get(ptyId),
      hostProvesAgent: (ptyId) => agents.launchedAgentHostProvesAgent(ptyId),
      readForeground: (ptyId, agent) => agents.readCommandMarkForeground(ptyId, agent),
      onFinishMark: (ptyId) => deps.output.terminalSideEffects.noteFinishMark(ptyId),
      onFinished: (ptyId, exitCode, startedAt) => this.finish(ptyId, exitCode, startedAt)
    })
  }

  /** An exited agent can leave its title behind; with the shell proven in front, the pane shows its
   *  tab's default title until the next title arrives. */
  async clearAgentTitle(ptyId: string): Promise<void> {
    const { records, output, agents, sessions, tabs } = this.deps
    const title = records.terminalTitles.display(ptyId)
    const agent = title ? resolveTerminalTitlePolicyAgentType(title) : null
    const pty = records.ptysById.get(ptyId)
    if (!title || agent === null || !pty) {
      return
    }
    const observed = output.titleTrackers.get(ptyId)?.lastTitle
    const incarnation = pty.incarnationId
    // Why the incarnation: a rebind keeps the record and runs another process.
    const unchanged = () =>
      records.ptysById.get(ptyId) === pty &&
      pty.incarnationId === incarnation &&
      records.terminalTitles.display(ptyId) === title &&
      output.titleTrackers.get(ptyId)?.lastTitle === observed
    const read = () => agents.readLaunchedAgentForeground(ptyId, isTuiAgent(agent) ? agent : null)
    // Sends held on a permission wait on this title; only the one read made before may release them.
    const laterReads =
      detectAgentStatusFromTitle(title) === 'permission' ? [] : SHELL_RETURN_READ_DELAYS_MS
    let foreground = await read()
    for (const delayMs of laterReads) {
      if (foreground === 'shell' || !unchanged()) {
        break
      }
      await new Promise((next) => setTimeout(next, delayMs))
      foreground = await read()
    }
    if (foreground !== 'shell' || !unchanged()) {
      return
    }
    const { tabId } = records.paneOfPty(pty)
    const tab = sessions
      .getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.tabsByWorktree[pty.worktreeId]?.find((candidate) => candidate.id === tabId)
    const shellTitle = titleAfterConfirmedShell(title, tab?.defaultTitle)
    if (shellTitle === null) {
      return
    }
    pty.titleDisplayClear = {
      title: shellTitle,
      observedAt: records.nextTitleObservationSequence(),
      observedAtEpochMs: Date.now()
    }
    output.onTitleAgentStatusChanged()
    tabs.agentStatusHeartbeat.observeSemanticTitle(ptyId)
    tabs.touchMobileSessionSnapshotsForPty(ptyId)
  }

  private finish(ptyId: string, exitCode: number | null, startedAt: number | undefined): void {
    const { orchestration, records, output, agents, input, workers } = this.deps
    if (isUserQuitExitStatus(exitCode)) {
      for (const paneKey of records.collectAgentStatusPaneKeysForPty(ptyId)) {
        orchestration.retireHookAuthority(paneKey, { userEnded: startedAt ?? 0 })
      }
    }
    // Why the agent: a title the shell or user set can name one too, and it must stay.
    if (agents.getPaneTerminalAgent(ptyId) !== null) {
      void this.clearAgentTitle(ptyId)
    }
    // A backgrounded pane's mark proves its agent's exit as a foreground pane's does.
    void workers.recheckHookAgentPresenceForPty(ptyId)
    const pty = records.ptysById.get(ptyId)
    const launchBefore = pty?.launchEvidence
    orchestration.retirePtyAgentLaunchAuthority(ptyId, true)
    if (pty) {
      recordLaunchExitCode(pty, launchBefore, exitCode, startedAt !== undefined)
    }
    const tracker = output.titleTrackers.get(ptyId)
    if (tracker) {
      tracker.lastCommandFinishSequence = records.nextTitleObservationSequence()
    }
    if (pty?.customCliLaunch) {
      void agents.ptyForegroundAgent.finishCustomCli(
        ptyId,
        tracker?.lastCommandFinishSequence ?? records.nextTitleObservationSequence()
      )
    }
    input.releaseScreenIdle(ptyId, null)
    output.terminalSideEffects.record(ptyId, { kind: 'command-finished', exitCode })
    agents.openCodeRunLifetime.onCommandFinished(ptyId, exitCode)
  }
}
