import { OrcaRuntimeWithRunCreateMobileSessionTerminal } from './mobile-terminal-renderer-create'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import { nameLocalTypedLineShell } from './agent-launch-typed-line-shell'
import { mcpRestartClaudeResumeFolder } from '../../session-lifecycle/projection/mcp-stale-terminal-pane-state'
import { buildAgentStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { resolveResumeLaunchRecipe } from '../../../../shared/agent-launch/choices/resume-launch-recipe'
import { resolveAgentStartupPlanInputs } from '../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  resolveWslHostAgentLaunchInputs,
  resolveWslHostAgentResumeInputs
} from './wsl-host-agent-terminal-launch'
import {
  agentLaunchQuotingShell,
  localAgentHostPlatform,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'

export type MobileTerminalCommandOptions = {
  command?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  agent?: TuiAgent
  agentPrompt?: string
  launchConfig?: SleepingAgentLaunchConfig
  launchAgent?: TuiAgent
}

/** What a resume reads from a recorded session; a SleepingAgentSessionRecord is one. */
export type ResumableAgentSessionSource = {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata
  /** The capture's connection; undefined when the caller compared hosts itself. */
  connectionId?: string | null
  launchConfig?: SleepingAgentLaunchConfig
  /** Explicit launch model/effort to carry onto the resumed command (e.g. worker follow-up). */
  launchPreferences?: AgentLaunchPreferences
  /** An account switch moving the conversation on purpose: resume it on the selected account. */
  useSelectedAccount?: true
}

export type MobileTerminalCommand = {
  command?: string
  env?: Record<string, string>
  envToDelete?: string[]
  startupCommandDelivery?: WorktreeStartupLaunch['startupCommandDelivery']
  launchConfig?: SleepingAgentLaunchConfig
  launchAgent?: TuiAgent
  /** Options `command` applies, shown on paired phones until the agent is typed into. */
  sessionOptions?: Record<string, SessionOptionValue>
  /** What the command was quoted for; the create spawns with it. */
  launchRuntime?: AgentLaunchRuntime
}

export type MobileTerminalResumeCommand = MobileTerminalCommand & {
  command: string
  resumeProviderSession: AgentProviderSessionMetadata
}

function normalizeOriginConnectionId(connectionId: string | null | undefined): string | null {
  return connectionId?.trim() || null
}

export abstract class OrcaRuntimeWithResolveMobileSessionTerminalCommand extends OrcaRuntimeWithRunCreateMobileSessionTerminal {
  /** A Claude conversation resumes on the account that holds it, not whichever is selected now:
   *  under another organization Claude stops at "This session belongs to another account". Windows
   *  shells have no per-command assignment, and SSH and WSL panes keep their own logins. */
  private owningClaudeResumeFolder(
    workspace: TerminalWorkspaceLaunchScope,
    record: ResumableAgentSessionSource,
    providerSession: AgentProviderSessionMetadata
  ): ClaudeResumeFolder | undefined {
    const settings = this.store?.getSettings()
    if (
      record.agent !== 'claude' ||
      record.useSelectedAccount ||
      workspace.connectionId ||
      process.platform === 'win32' ||
      !settings?.claudeManagedAccounts?.length
    ) {
      return undefined
    }
    try {
      return mcpRestartClaudeResumeFolder(
        providerSession,
        undefined,
        this.accounts.getClaudeAccountsSnapshot(),
        settings
      )
    } catch {
      // Unread folders resume on the selection, as before.
      return undefined
    }
  }

  /** The `--resume` launch for a pane's recorded agent session, as the host window's cold restore builds it. */
  protected resolveMobileSessionResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: ResumableAgentSessionSource & { claudeResumeFolder?: ClaudeResumeFolder }
  ): MobileTerminalResumeCommand | null {
    const providerSession = normalizeAgentProviderSession(record.providerSession)
    if (!this.store || !providerSession || !isResumableTuiAgent(record.agent)) {
      return null
    }
    // Transcript ids belong to their capture host; another machine cannot resume them.
    if (
      record.connectionId !== undefined &&
      normalizeOriginConnectionId(record.connectionId) !==
        normalizeOriginConnectionId(workspace.connectionId)
    ) {
      return null
    }
    const settings = this.store.getSettings()
    if (!isTuiAgentEnabled(record.agent, settings.disabledTuiAgents)) {
      return null
    }
    const sessionOptions = this.toAgentSessionOptions(record.launchPreferences)
    const launchRuntime = this.resolveAgentLaunchRuntime(workspace, record.agent)
    const { launchConfig } = record
    const claudeResumeFolder =
      record.claudeResumeFolder ?? this.owningClaudeResumeFolder(workspace, record, providerSession)
    // Throws WslHostWindowsOnlyAgentError; callers choose refusal or a plain-shell restore.
    const resumeInputs = resolveWslHostAgentResumeInputs({
      agent: record.agent,
      providerSession,
      cmdOverrides: settings.agentCmdOverrides ?? {},
      ...resolveResumeLaunchRecipe(launchConfig, record.agent, providerSession),
      ...(sessionOptions
        ? {
            sessionOptions,
            sessionOptionsOverrideAgentArgs: true,
            sessionOptionsOverrideRecordedCommand: true
          }
        : {}),
      platform: launchRuntime.platform,
      agentHostPlatform: workspace.connectionId
        ? undefined
        : localAgentHostPlatform(launchRuntime.platform, launchRuntime.pty.shellOverride),
      shell: agentLaunchQuotingShell(launchRuntime),
      isRemote: Boolean(workspace.connectionId),
      launchCwd: workspace.path,
      ...(claudeResumeFolder && {
        claudeResumeFolder,
        typedLineShell: nameLocalTypedLineShell({
          isRemote: Boolean(workspace.connectionId),
          shellOverride: launchRuntime.pty.shellOverride
        })
      })
    })
    const startupPlan = buildAgentResumeStartupPlan(resumeInputs)
    if (!startupPlan) {
      return null
    }
    return {
      command: startupPlan.launchCommand,
      env: startupPlan.env,
      launchConfig: startupPlan.launchConfig,
      launchAgent: record.agent,
      startupCommandDelivery: startupPlan.startupCommandDelivery,
      launchRuntime,
      resumeProviderSession: providerSession
    }
  }

  protected async resolveMobileSessionTerminalCommand(
    workspace: TerminalWorkspaceLaunchScope,
    opts: MobileTerminalCommandOptions
  ): Promise<MobileTerminalCommand> {
    if (opts.command || !opts.agent) {
      return {
        command: opts.command,
        env: opts.env,
        envToDelete: opts.envToDelete,
        launchConfig: opts.launchConfig,
        launchAgent: opts.launchAgent,
        startupCommandDelivery: opts.startupCommandDelivery
      }
    }
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    const settings = this.store.getSettings()
    if (!isTuiAgentEnabled(opts.agent, settings.disabledTuiAgents)) {
      throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
    }
    const launchRuntime = this.resolveAgentLaunchRuntime(workspace, opts.agent)
    const startupPlan = buildAgentStartupPlan({
      ...resolveWslHostAgentLaunchInputs(
        resolveAgentStartupPlanInputs({
          agent: opts.agent,
          settings,
          // Quote for the execution host, even when the mobile client runs another OS.
          platform: launchRuntime.platform,
          shell: agentLaunchQuotingShell(launchRuntime),
          // SSH uses relay-shim orca, never the local Linux orca-ide rename.
          isRemote: Boolean(workspace.connectionId)
        })
      ),
      prompt: opts.agentPrompt ?? '',
      allowEmptyPromptLaunch: true
    })
    if (!startupPlan) {
      throw new Error(`Could not build launch command for ${opts.agent}.`)
    }
    if (opts.agentPrompt && startupPlan.followupPrompt) {
      throw new Error(`Agent ${opts.agent} does not support startup prompt quick commands.`)
    }
    return {
      command: startupPlan.launchCommand,
      env: startupPlan.env,
      // Codex real-home resumes need envToDelete to strip inherited CODEX_HOME.
      envToDelete: opts.envToDelete,
      launchConfig: startupPlan.launchConfig,
      launchAgent: opts.agent,
      ...(startupPlan.sessionOptions ? { sessionOptions: startupPlan.sessionOptions } : {}),
      startupCommandDelivery: startupPlan.startupCommandDelivery,
      launchRuntime
    }
  }
}
