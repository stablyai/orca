import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { WorktreeSleepResumeCapture } from '../../terminal/stop/worktree-sleep-resume-records'
import { indexedPaneBinding } from './stored-pane-binding'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithResumeAgentSessionInWorkspace } from './resume-agent-session-in-workspace'
import type { PaneRestartSession } from './restart-agent-pane-types'

export abstract class OrcaRuntimeWithPaneRestartPreflight extends OrcaRuntimeWithResumeAgentSessionInWorkspace {
  protected readonly agentPaneRestartsByPaneKey = new Set<string>()

  async manualPaneRestartRefusal({
    agent,
    pty,
    paneKey,
    session
  }: AutomaticSwitchTerminalPane): Promise<string | null> {
    const pane = parsePaneKey(paneKey)
    if (!pane || !session || this.paneOfPty(this.ptysById.get(pty.ptyId)).paneKey !== paneKey) {
      return 'not_local'
    }
    if (
      !this.ptyController?.stopAndWait ||
      (agent === 'codex' && !this.ptyController.prepareCodexAccountRestart)
    ) {
      return 'restart_unavailable'
    }
    const { tabId, leafId } = pane
    const { worktreeId } = pty
    const resumed = { agent, providerSession: session }
    const refusal = () => {
      if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
        return 'viewer_cannot_follow'
      }
      const ref = { worktreeId, tabId, leafId }
      const local = this.store?.getWorkspaceSession?.('local')
      const localBinding = local?.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId?.[leafId]
      return (localBinding && indexedPaneBinding(ref, local) !== pty.ptyId) ||
        indexedPaneBinding(ref, this.getWorkspaceSessionForWorktree(worktreeId), this.store) !==
          pty.ptyId
        ? 'saved_layout_differs'
        : this.agentPaneRestartsByPaneKey.has(`${worktreeId}\0${tabId}\0${leafId}`)
          ? 'restart_in_progress'
          : this.agentSessionResumeClaims.isHeld(resumed)
            ? 'resume_in_progress'
            : null
    }
    const rejected = refusal()
    if (rejected) {
      return rejected
    }
    if (!(await this.resolvePaneRestart(pty, resumed, true))) {
      return 'no_resume_command'
    }
    return refusal()
  }

  protected async resolvePaneRestart(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = !!session.manualMove
  ) {
    const { providerSession } = session
    if (exact && !providerSession) {
      return null
    }
    return this.resolveTerminalWorkspaceLaunchScope(
      `id:${physicalWorkspaceOf(pty.worktreeId)}`,
      undefined,
      exact ? { readOnly: true } : undefined
    )
      .then((workspace) => {
        if (exact && workspace.connectionId) {
          return null
        }
        return providerSession
          ? this.resolveMobileSessionResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: pty.launchConfig ?? undefined
            })
          : this.resolveMobileSessionTerminalCommand(workspace, { agent: session.agent })
      })
      .then((resume) => {
        if (exact && resume) {
          const runtime = resume.launchRuntime
          if (
            !resume.command ||
            (runtime &&
              localAgentHostPlatform(runtime.platform, runtime.pty.shellOverride) !==
                process.platform)
          ) {
            return null
          }
        }
        return resume
      })
      .catch(() => null)
  }
}
// A detached pane can have exact adapter evidence but no hook row left to capture.
export function retainManualResume(
  capture: WorktreeSleepResumeCapture | null,
  pty: RuntimePtyWorktreeRecord,
  paneKey: string,
  { agent, providerSession }: PaneRestartSession
): boolean {
  const entry = capture?.get(pty.ptyId)
  if (
    !entry ||
    entry.retiredPaneKeys.includes(paneKey) ||
    !providerSession ||
    !isResumableTuiAgent(agent)
  ) {
    return false
  }
  const record = entry.records.find((row) => row.paneKey === paneKey)
  if (record) {
    return (
      record.agent === agent &&
      agentProviderSessionsEqual(agent, providerSession, record.providerSession)
    )
  }
  const now = Date.now()
  entry.records.push({
    paneKey,
    worktreeId: pty.worktreeId,
    agent,
    providerSession,
    state: 'done',
    prompt: '',
    capturedAt: now,
    updatedAt: now,
    connectionId: null,
    origin: 'worktree-sleep',
    restoreOnTabOpenOnly: true,
    launchConfig: pty.launchConfig ?? undefined
  })
  return true
}
