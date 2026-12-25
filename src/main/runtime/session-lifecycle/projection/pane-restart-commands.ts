import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { localAgentHostPlatform } from '#shared/agent-launch/startup/agent-launch-runtime'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { OrcaRuntimeWithMobileTerminals as MobileTerminals } from '../../terminal/launch/mobile-terminals-runtime'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import { resolveRecordedFreshAntigravityRestartCommand } from './antigravity-fresh-restart-command'
import { movedConversationLaunchConfig } from './manual-pane-recovery'
import type { RunningAgentPanes } from './running-agent-panes'
import type { PaneRestartSession } from './restart-agent-pane-types'

type LaunchScope = Awaited<
  ReturnType<RuntimeConstructionServices['resolveTerminalWorkspaceLaunchScope']>
>

export type PaneRestartCommandsHost = {
  getPanes(): Pick<RunningAgentPanes, 'paneKeyOf' | 'statusRowsOf' | 'savedSessionOf'>
  getStore(): RuntimeStore | null
  resolveLaunchScope(
    ...scope: Parameters<RuntimeConstructionServices['resolveTerminalWorkspaceLaunchScope']>
  ): Promise<LaunchScope>
  resolveResumeCommand(
    ...resume: Parameters<MobileTerminals['resolveMobileSessionResumeCommand']>
  ): ReturnType<MobileTerminals['resolveMobileSessionResumeCommand']>
  resolveFreshCommand(
    workspace: LaunchScope,
    agent: PaneRestartSession['agent']
  ): ReturnType<MobileTerminals['resolveMobileSessionTerminalCommand']>
  resolveLaunchRuntime(
    workspace: LaunchScope,
    agent: PaneRestartSession['agent']
  ): ReturnType<Parameters<typeof resolveRecordedFreshAntigravityRestartCommand>[3]>
}

/** The command that starts a pane's agent again: its conversation resumed, else a fresh start. */
export class PaneRestartCommands {
  constructor(private readonly host: PaneRestartCommandsHost) {}

  async resolve(
    pty: RuntimePtyWorktreeRecord,
    session: PaneRestartSession,
    exact = !!session.manualMove
  ) {
    const { providerSession } = session
    if (exact && !providerSession) {
      return null
    }
    return this.host
      .resolveLaunchScope(
        `id:${physicalWorkspaceOf(pty.worktreeId)}`,
        undefined,
        exact ? { readOnly: true } : undefined
      )
      .then((workspace) => {
        const store = this.host.getStore()
        if (exact && workspace.connectionId) {
          return null
        }
        const panes = this.host.getPanes()
        const paneKey = panes.paneKeyOf(pty) ?? ''
        return providerSession
          ? this.host.resolveResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig: movedConversationLaunchConfig(
                pty,
                { agent: session.agent, providerSession },
                panes.statusRowsOf(paneKey),
                panes.savedSessionOf(pty, paneKey)
              )
            })
          : ((store &&
              resolveRecordedFreshAntigravityRestartCommand(
                pty,
                session,
                store.getSettings().disabledTuiAgents,
                () => this.host.resolveLaunchRuntime(workspace, session.agent)
              )) ??
              this.host.resolveFreshCommand(workspace, session.agent))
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
