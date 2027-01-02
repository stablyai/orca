import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import { recordLaunchConfigForStatus } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import {
  conversationAgentOf,
  customAgentIdOfLaunch,
  launchConfigNamedByStatus
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { localAgentHostPlatform } from '#shared/agent-launch/startup/agent-launch-runtime'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import { resolveRecordedFreshAntigravityRestartCommand } from './antigravity-fresh-restart-command'
import type { PaneRestartSession } from './restart-agent-pane-types'
import { paneRestartLaunchConfig } from '#shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'

type LaunchScope = Awaited<ReturnType<WorkspaceLookups['resolveTerminalWorkspaceLaunchScope']>>

type PaneRestartCommandsHost = {
  getStore(): RuntimeStore | null
  getSavedRecord(pty: RuntimePtyWorktreeRecord): SleepingAgentSessionRecord | undefined
  getStatusRows(pty: RuntimePtyWorktreeRecord): readonly AgentStatusIpcPayload[]
  resolveLaunchScope(
    ...scope: Parameters<WorkspaceLookups['resolveTerminalWorkspaceLaunchScope']>
  ): Promise<LaunchScope>
  resolveResumeCommand(
    ...resume: Parameters<TerminalLaunches['resolveMobileSessionResumeCommand']>
  ): ReturnType<TerminalLaunches['resolveMobileSessionResumeCommand']>
  resolveFreshCommand(
    workspace: LaunchScope,
    agent: PaneRestartSession['agent'],
    recordedLaunch?: SleepingAgentLaunchConfig
  ): ReturnType<TerminalLaunches['resolveMobileSessionTerminalCommand']>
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
        const recorded =
          providerSession &&
          recordLaunchConfigForStatus(this.host.getSavedRecord(pty), {
            agentType: session.agent,
            providerSession
          })
        const row =
          providerSession &&
          this.host
            .getStatusRows(pty)
            .find(
              (candidate) =>
                conversationAgentOf(candidate.agentType, candidate.harness) === session.agent &&
                agentProviderSessionsEqual(
                  session.agent,
                  candidate.providerSession,
                  providerSession
                )
            )
        const launchConfig = paneRestartLaunchConfig(session, {
          launchAgent: pty.launchAgent,
          // The pane may hold a later launch than the one that ran this conversation.
          launchConfig:
            launchConfigNamedByStatus(
              (pty.launchConfig && pty.launchEvidence?.kind === 'held' && recorded) ||
                pty.launchConfig ||
                // Without its id, a custom agent would resume as plain Claude on another login.
                (recorded && customAgentIdOfLaunch(recorded) ? recorded : undefined),
              row?.agentType,
              row?.harness
            ) ?? null
        })
        return providerSession
          ? this.host.resolveResumeCommand(workspace, {
              ...session,
              providerSession,
              launchConfig
            })
          : ((store &&
              resolveRecordedFreshAntigravityRestartCommand(
                pty,
                session,
                store.getSettings().disabledTuiAgents,
                () => this.host.resolveLaunchRuntime(workspace, session.agent)
              )) ??
              this.host.resolveFreshCommand(
                workspace,
                session.agent,
                // A chat's own Start new keeps its recorded command, arguments and env, as the window's does.
                session.keepLaunchModel ? launchConfig : undefined
              ))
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
