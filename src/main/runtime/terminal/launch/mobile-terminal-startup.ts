import { buildWindowsDispatchBriefPointer } from '#shared/orchestration/workers/dispatch-brief-pointer'
import {
  resolveTerminalOrchestrationCliCommand,
  runtimeOrchestrationCliCommand
} from '../../orchestration/workers/launch/orchestration-cli-command'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { toAgentSessionOptions } from '../../session-construction/agent-session/agent-session-launch-options'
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
import {
  customAgentIdOfLaunch,
  resolveRecordedFreshLaunch
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import { nameLocalTypedLineShell } from './agent-launch-typed-line-shell'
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
  /** A fresh `agent` launch keeping this recorded command, arguments and env instead of today's settings. */
  recordedLaunch?: SleepingAgentLaunchConfig
}

/** What a resume reads from a recorded session; a SleepingAgentSessionRecord is one. */
type ResumableAgentSessionSource = {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata
  /** The capture's connection; undefined when the caller compared hosts itself. */
  connectionId?: string | null
  launchConfig?: SleepingAgentLaunchConfig
  /** Explicit launch model/effort to carry onto the resumed command (e.g. worker follow-up). */
  launchPreferences?: AgentLaunchPreferences
  workerDispatchId?: string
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
  startupPromptCarried?: true
}

function normalizeOriginConnectionId(connectionId: string | null | undefined): string | null {
  return connectionId?.trim() || null
}

type RuntimeMobileTerminalCommandsHost = {
  getStore(): RuntimeStore | null
  resolveAgentLaunchRuntime(
    workspace: TerminalWorkspaceLaunchScope,
    agent: TuiAgent
  ): AgentLaunchRuntime
}

/** Builds the command line a paired client's terminal, or a restored pane, starts with. */
export class RuntimeMobileTerminalCommands {
  constructor(private readonly host: RuntimeMobileTerminalCommandsHost) {}

  /** The `--resume` launch for a pane's recorded agent session, as the host window's cold restore builds it. */
  resolveResume(
    workspace: TerminalWorkspaceLaunchScope,
    record: ResumableAgentSessionSource & { claudeResumeFolder?: ClaudeResumeFolder }
  ): MobileTerminalResumeCommand | null {
    const store = this.host.getStore()
    const providerSession = normalizeAgentProviderSession(record.providerSession)
    if (!store || !providerSession || !isResumableTuiAgent(record.agent)) {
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
    const settings = store.getSettings()
    // Turning off built-in Claude leaves custom agents on.
    if (
      !customAgentIdOfLaunch(record.launchConfig) &&
      !isTuiAgentEnabled(record.agent, settings.disabledTuiAgents)
    ) {
      return null
    }
    const sessionOptions = toAgentSessionOptions(record.launchPreferences)
    const launchRuntime = this.host.resolveAgentLaunchRuntime(workspace, record.agent)
    const { launchConfig } = record
    // Throws WslHostWindowsOnlyAgentError; callers choose refusal or a plain-shell restore.
    const resumeInputs = resolveWslHostAgentResumeInputs({
      agent: record.agent,
      providerSession,
      cmdOverrides: settings.agentCmdOverrides ?? {},
      ...resolveResumeLaunchRecipe(launchConfig, record.agent, providerSession, settings),
      ...(sessionOptions
        ? {
            sessionOptions,
            listedEfforts: record.launchPreferences?.listedEfforts,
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
      ...(record.claudeResumeFolder && {
        claudeResumeFolder: record.claudeResumeFolder,
        typedLineShell: nameLocalTypedLineShell({
          isRemote: Boolean(workspace.connectionId),
          shellOverride: launchRuntime.pty.shellOverride
        })
      })
    })
    const workerBrief =
      record.agent === 'codebuddy' && record.workerDispatchId
        ? buildWindowsDispatchBriefPointer(
            record.workerDispatchId,
            resolveTerminalOrchestrationCliCommand({
              connectionId: workspace.connectionId,
              worktreeId: workspace.id,
              isWsl: process.platform === 'win32' && resumeInputs.agentHostPlatform === 'linux',
              runtimeCliCommand: runtimeOrchestrationCliCommand()
            })
          )
        : undefined
    const startupPlan = buildAgentResumeStartupPlan({ ...resumeInputs, workerBrief })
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
      ...(workerBrief ? { startupPromptCarried: true as const } : {}),
      resumeProviderSession: providerSession
    }
  }

  async resolveLaunch(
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
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const stored = store.getSettings()
    if (!isTuiAgentEnabled(opts.agent, stored.disabledTuiAgents)) {
      throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
    }
    const launchRuntime = this.host.resolveAgentLaunchRuntime(workspace, opts.agent)
    const recorded = opts.recordedLaunch
      ? resolveRecordedFreshLaunch(opts.recordedLaunch, agentLaunchQuotingShell(launchRuntime))
      : undefined
    if (recorded === null) {
      throw new Error('custom_agent_unavailable')
    }
    // A recorded launch replays its own command and model; the recipe keeps no effort, so today's options stay.
    const settings = recorded
      ? {
          ...stored,
          agentLaunchChoices: {
            ...stored.agentLaunchChoices,
            [opts.agent]: { ...stored.agentLaunchChoices?.[opts.agent], model: undefined }
          },
          ...(recorded.agentCommand
            ? {
                agentCmdOverrides: {
                  ...stored.agentCmdOverrides,
                  [opts.agent]: recorded.agentCommand
                }
              }
            : {})
        }
      : stored
    const inputs = resolveWslHostAgentLaunchInputs(
      resolveAgentStartupPlanInputs({
        agent: opts.agent,
        settings,
        // Quote for the execution host, even when the mobile client runs another OS.
        platform: launchRuntime.platform,
        shell: agentLaunchQuotingShell(launchRuntime),
        // SSH uses relay-shim orca, never the local Linux orca-ide rename.
        isRemote: Boolean(workspace.connectionId),
        // A recorded command already carries its arguments; pass them through one field only.
        ...(recorded
          ? { agentArgs: recorded.agentCommand ? null : recorded.agentArgs || null }
          : {})
      })
    )
    const startupPlan = buildAgentStartupPlan({
      ...inputs,
      // The recorded env goes into the plan, so the launch and the recipe it saves agree.
      ...(recorded ? { agentEnv: { ...inputs.agentEnv, ...recorded.agentEnv } } : {}),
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
      // The recorded command already carries its args; the recipe still names them, as a resume records them.
      launchConfig:
        recorded?.agentCommand && !startupPlan.launchConfig.agentArgs
          ? { ...startupPlan.launchConfig, agentArgs: recorded.agentArgs ?? '' }
          : startupPlan.launchConfig,
      launchAgent: opts.agent,
      ...(startupPlan.sessionOptions ? { sessionOptions: startupPlan.sessionOptions } : {}),
      startupCommandDelivery: startupPlan.startupCommandDelivery,
      launchRuntime
    }
  }
}
