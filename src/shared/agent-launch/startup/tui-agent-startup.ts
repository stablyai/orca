import { withoutBlockedFullAccess } from '../permissions/agent-full-access-args'
import { withFreshOmpLaunch, isFreshOmpLaunchCommand } from './omp-fresh-launch'
import { withOmpDraftCleanup } from './omp-draft-launch'
import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'
import {
  clearEnvCommand,
  commandSeparator,
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import {
  AGENT_PROMPT_FLAGS,
  promptFlagArgs,
  type FlagPromptDashForm
} from '../catalog/agent-prompt-flags'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import type { StartupCommandDelivery } from './codex-startup-delivery'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { planHermesStartupQuery } from './hermes-startup-query'
import { inlineAgentDraftFitsPlatform } from './agent-draft-platform-limit'
import type { TuiAgent } from '../catalog/tui-agent'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { AgentLaunchOptionInputs } from '../../agent-session/options/launch/agent-session-option-launch'
import { resolveAgentLaunchCommand } from './tui-agent-launch-command'
import { withPlanPowerShellCallOperator } from './powershell-call-operator'
import { argvPromptSeparator } from './argv-prompt-separator'
import { appliedSessionOptionProps, buildFlagPromptStartupPlan } from './flag-prompt-startup'

export type AgentStartupPlan = {
  agent: TuiAgent
  launchCommand: string
  expectedProcess: string
  followupPrompt: string | null
  launchConfig: SleepingAgentLaunchConfig
  launchToken?: string
  draftPrompt?: string | null
  env?: Record<string, string>
  startupCommandDelivery?: StartupCommandDelivery
  /** Carry only emitted base model IDs so native chat shows launch-backed session options. */
  sessionOptions?: Record<string, SessionOptionValue>
}

type AgentStartupPlanArgs = AgentLaunchOptionInputs & {
  agent: TuiAgent
  prompt: string
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  allowEmptyPromptLaunch?: boolean
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  /** Remote Linux deploys orca, so skip the local-only orca-ide rename. */
  isRemote?: boolean
  /** Orca types into this launch after start, so a startup update prompt would take that input. */
  suppressStartupUpdatePrompt?: boolean
  antigravityAgentViewOnStart?: true
  /** Orca pastes a prompt or draft into this launch after start rather than carrying it on the line. */
  pastesPromptAfterStart?: boolean
}

function flagPromptSuffix(
  flag: string,
  prompt: string,
  shell: AgentStartupShell,
  dashForm?: FlagPromptDashForm
): string {
  const [first, second] = promptFlagArgs(flag, prompt, dashForm)
  return second === undefined
    ? quoteStartupArg(first, shell)
    : `${first} ${quoteStartupArg(second, shell)}`
}

export function buildAgentStartupPlan(args: AgentStartupPlanArgs): AgentStartupPlan | null {
  const allowed = withoutBlockedFullAccess(args, {
    agent: args.agent,
    platform: args.platform,
    shell: resolveStartupShell(args.platform, args.shell)
  })
  return withPlanPowerShellCallOperator(planAgentStartup(allowed), args.shell)
}

function planAgentStartup(args: AgentStartupPlanArgs): AgentStartupPlan | null {
  const { agent, prompt, cmdOverrides, platform, allowEmptyPromptLaunch = false } = args
  const shell = resolveStartupShell(platform, args.shell)
  const trimmedPrompt = prompt.trim()
  const config = TUI_AGENT_CONFIG[agent]
  const usesQuery = config.promptInjectionMode === 'hermes-query' && Boolean(trimmedPrompt)
  const commandInputs = {
    agent,
    cmdOverrides,
    platform,
    shell,
    sessionOptions: args.sessionOptions,
    listedEfforts: args.listedEfforts,
    sessionOptionsOverrideAgentArgs: args.sessionOptionsOverrideAgentArgs,
    isRemote: args.isRemote
  }
  const baseCommand = resolveAgentLaunchCommand({
    ...commandInputs,
    agentArgs: usesQuery ? null : args.agentArgs,
    suppressStartupUpdatePrompt: args.suppressStartupUpdatePrompt,
    // Agent View on Start takes whatever Orca types or pastes after start; an argv prompt reaches the composer.
    suppressAntigravityAgentView:
      args.antigravityAgentViewOnStart &&
      Boolean(args.suppressStartupUpdatePrompt || args.pastesPromptAfterStart)
  })
  if (!baseCommand.ok) {
    return null
  }
  const launchCommand =
    agent === 'omp' ? withFreshOmpLaunch(baseCommand.command, shell) : baseCommand.command
  // Hermes query launches splice agentArgs themselves; record them anyway so a resume keeps them.
  const recordedCommand = usesQuery
    ? resolveAgentLaunchCommand({ ...commandInputs, agentArgs: args.agentArgs })
    : baseCommand
  const launchConfig = buildSleepingAgentLaunchConfig({
    ...args,
    ...(recordedCommand.ok ? recordedCommand.resumeLaunch : baseCommand.resumeLaunch)
  })
  // Updater overrides belong to this launch, not the saved session's environment.
  const agentEnv = baseCommand.startupEnv
    ? { ...args.agentEnv, ...baseCommand.startupEnv }
    : args.agentEnv

  if (!trimmedPrompt) {
    if (!allowEmptyPromptLaunch) {
      return null
    }
    return {
      agent,
      launchCommand,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(agentEnv ? { env: { ...agentEnv } } : {})
    }
  }

  const argvReserved = config.argvReservedPrompts?.includes(trimmedPrompt) === true
  const argvFile = config.argvAtPromptsAreFiles === true && trimmedPrompt.startsWith('@')
  const quotedPrompt = quoteStartupArg(
    `${argvFile ? ' ' : ''}${trimmedPrompt}${argvReserved ? ' ' : ''}`,
    shell
  )

  // Windows PTYs type launch lines without script staging, so any raw C0/DEL byte (cmd CR/LF or
  // Ctrl-C/U/ESC/TAB/BS in cmd or PowerShell) edits or aborts the line; deliver post-start instead.
  const windowsUnsafeInlinePrompt =
    (shell === 'cmd' || shell === 'powershell') && hasControlByte(quotedPrompt)
  if (config.promptInjectionMode === 'argv' && !windowsUnsafeInlinePrompt) {
    const promptSeparator =
      config.argvPromptSeparatorDashPromptsOnly && !trimmedPrompt.startsWith('-')
        ? ''
        : argvPromptSeparator(agent, baseCommand.command, args.agentArgs, shell)
    // When a wrapper blocks `--` (e.g. Happy for Claude), a leading space keeps dash text from reading as an option.
    const argvPrompt =
      promptSeparator === null && trimmedPrompt.startsWith('-')
        ? quoteStartupArg(` ${trimmedPrompt}`, shell)
        : quotedPrompt
    const promptSuffix = `${promptSeparator ?? ''} ${argvPrompt}`
    return {
      agent,
      launchCommand:
        agent === 'omp'
          ? withFreshOmpLaunch(baseCommand.command, shell, promptSuffix)
          : `${launchCommand}${promptSuffix}`,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(agent === 'codex' ? { startupCommandDelivery: 'shell-ready' as const } : {}),
      ...(agentEnv ? { env: { ...agentEnv } } : {})
    }
  }

  if (config.promptInjectionMode === 'flag-prompt' && !windowsUnsafeInlinePrompt) {
    return buildFlagPromptStartupPlan({
      agent,
      launchCommand,
      quotedPrompt,
      prompt: trimmedPrompt,
      shell,
      launchConfig,
      sessionOptions: baseCommand.appliedSessionOptions,
      agentEnv
    })
  }

  if (config.promptInjectionMode === 'hermes-query') {
    const queryPlan = planHermesStartupQuery({
      baseCommand: baseCommand.command,
      agentArgs: args.agentArgs,
      prompt: trimmedPrompt,
      agentEnv,
      platform,
      shell,
      isRemote: args.isRemote
    })
    if (!queryPlan) {
      return null
    }
    return {
      agent,
      // Hermes chat --query owns readiness/submission; Orca only bounds and quotes its native invocation.
      launchCommand: queryPlan.command,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(queryPlan.env ? { env: queryPlan.env } : {})
    }
  }

  if (
    (config.promptInjectionMode === 'flag-prompt-interactive' ||
      config.promptInjectionMode === 'flag-interactive') &&
    !windowsUnsafeInlinePrompt
  ) {
    const flag = AGENT_PROMPT_FLAGS[config.promptInjectionMode]
    return {
      agent,
      launchCommand: `${launchCommand} ${flagPromptSuffix(flag, trimmedPrompt, shell, config.flagPromptDashForm)}`,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(agentEnv ? { env: { ...agentEnv } } : {})
    }
  }

  return {
    agent,
    launchCommand,
    expectedProcess: config.expectedProcess,
    followupPrompt: trimmedPrompt,
    launchConfig,
    ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
    ...(agentEnv ? { env: { ...agentEnv } } : {})
  }
}

/** Offer launch-command delivery for these agents; the built plan decides whether the actual prompt fits its shell. */
export function agentPromptRidesLaunchCommand(agent: TuiAgent): boolean {
  return TUI_AGENT_CONFIG[agent].promptInjectionMode !== 'stdin-after-start'
}

export type AgentDraftLaunchPlan = {
  agent: TuiAgent
  launchCommand: string
  expectedProcess: string
  launchConfig: SleepingAgentLaunchConfig
  env?: Record<string, string>
  startupCommandDelivery?: StartupCommandDelivery
  sessionOptions?: Record<string, SessionOptionValue>
}

export function buildAgentDraftLaunchPlan(requested: {
  agent: TuiAgent
  draft: string
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: boolean
  isRemote?: boolean
}): AgentDraftLaunchPlan | null {
  const { agent, draft, platform } = requested
  const shell = resolveStartupShell(platform, requested.shell)
  const args = withoutBlockedFullAccess(requested, { agent, platform, shell })
  const { cmdOverrides } = args
  const config = TUI_AGENT_CONFIG[agent]
  const trimmed = draft.trim()
  if (!trimmed) {
    return null
  }
  const baseCommand = resolveAgentLaunchCommand({
    agent,
    cmdOverrides,
    platform,
    shell,
    agentArgs: args.agentArgs,
    sessionOptions: args.sessionOptions,
    sessionOptionsOverrideAgentArgs: args.sessionOptionsOverrideAgentArgs,
    isRemote: args.isRemote
  })
  if (!baseCommand.ok) {
    return null
  }
  const launchCommand =
    agent === 'omp' ? withFreshOmpLaunch(baseCommand.command, shell) : baseCommand.command
  const launchConfig = buildSleepingAgentLaunchConfig({
    ...args,
    ...baseCommand.resumeLaunch
  })
  let plan: AgentDraftLaunchPlan | null = null
  if (config.draftPromptFlag) {
    const suffix = flagPromptSuffix(
      config.draftPromptFlag,
      trimmed,
      shell,
      config.flagPromptDashForm
    )
    if ((shell === 'cmd' || shell === 'powershell') && hasControlByte(suffix)) {
      // Why: Windows PTYs type launch lines directly; raw C0/DEL bytes (or cmd CR/LF) edit/submit the line early.
      return null
    }
    plan = {
      agent,
      launchCommand: `${launchCommand} ${suffix}`,
      expectedProcess: config.expectedProcess,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      // Why: native draft flags carry user text on argv and must survive rc-file startup.
      ...(agent === 'codex' ? { startupCommandDelivery: 'shell-ready' as const } : {}),
      ...(args.agentEnv ? { env: { ...args.agentEnv } } : {})
    }
  } else if (config.draftPromptEnvVar) {
    const clearVar = clearEnvCommand(config.draftPromptEnvVar, shell)
    plan = {
      agent,
      launchCommand:
        agent === 'omp' && isFreshOmpLaunchCommand(launchCommand)
          ? withOmpDraftCleanup(launchCommand, shell)
          : `${launchCommand}${commandSeparator(shell)}${clearVar}`,
      expectedProcess: config.expectedProcess,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      env: { ...args.agentEnv, [config.draftPromptEnvVar]: trimmed }
    }
  }
  const launchPlan = withPlanPowerShellCallOperator(plan, args.shell)
  if (
    !launchPlan ||
    !inlineAgentDraftFitsPlatform({
      command: launchPlan.launchCommand,
      env: launchPlan.env,
      platform
    })
  ) {
    return null
  }
  return launchPlan
}
