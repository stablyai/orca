import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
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

  async manualPaneRestartRefusal(
    { agent, pty, paneKey, session }: AutomaticSwitchTerminalPane,
    listing?: object
  ): Promise<string | null> {
    const incarnationId = pty.incarnationId ?? null
    const pane = parsePaneKey(paneKey)
    if (!pane || !session) {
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
      const live = this.ptysById.get(pty.ptyId)
      const recorded = this.paneOfPty(live)
      if (
        !isLocalLivePty(live) ||
        (live.incarnationId ?? null) !== incarnationId ||
        isRemoteRuntimePtyId(pty.ptyId) ||
        !recorded.tabId ||
        recorded.paneKey !== paneKey
      ) {
        return 'not_local'
      }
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
    const busy = await this.isProviderSessionLiveInAnotherPane(
      resumed,
      paneKey,
      undefined,
      listing
    ).catch(() => true)
    return refusal() ?? (busy ? 'busy' : null)
  }

  protected async resolvePaneRestart(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = false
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
              launchConfig: pty.launchConfig ?? undefined,
              // Only a move onto the selected account, and only with the person's consent, may
              // continue a chat another organization started; owner-account restarts never do.
              claudeAllowAccountSwitch:
                session.agent === 'claude' &&
                session.useSelectedAccount === true &&
                this.store?.getSettings().claudeAccountSwitchAcrossOrganizations === true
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
