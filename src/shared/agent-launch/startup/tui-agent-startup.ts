import { withFreshOmpLaunch, isFreshOmpLaunchCommand } from './omp-fresh-launch'
import { withOmpDraftCleanup } from './omp-draft-launch'
import '../../agent-status/process/shell-process-detection'
import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'
import {
  clearEnvCommand,
  commandSeparator,
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import type { StartupCommandDelivery } from './codex-startup-delivery'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { planHermesStartupQuery } from './hermes-startup-query'
import { inlineAgentDraftFitsPlatform } from './agent-draft-platform-limit'
import { resolveWorkerAdapterLaunch } from './doubao-worker-adapter-launch'
import type { TuiAgent } from '../catalog/tui-agent'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import { resolveAgentLaunchCommand } from './tui-agent-launch-command'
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

export function buildAgentStartupPlan(args: {
  agent: TuiAgent
  prompt: string
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  allowEmptyPromptLaunch?: boolean
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: boolean
  /** Remote Linux deploys orca, so skip the local-only orca-ide rename. */
  isRemote?: boolean
  /** Orca types into this launch after start, so a startup update prompt would take that input. */
  suppressStartupUpdatePrompt?: boolean
  /**
   * Pre-resolved adapter module FILE PATH for env-carrier agents that declare a workerAdapter
   * (doubao). Node-side callers pass resolveDoubaoWorkerAdapterModule(); the renderer passes
   * nothing (it cannot touch the filesystem), which fail-closes doubao plans to null — the
   * same outcome the renderer already produced, now without node imports in its bundle.
   */
  workerAdapterModulePath?: string | null
}): AgentStartupPlan | null {
  const { agent, prompt, cmdOverrides, platform, allowEmptyPromptLaunch = false } = args
  const shell = resolveStartupShell(platform, args.shell)
  const trimmedPrompt = prompt.trim()
  const config = TUI_AGENT_CONFIG[agent]
  // An agent whose only launch is the user's own command must not fall back to its detection
  // name: the built-in `doubao` may not exist, and the adapter would then report a launch that
  // never reached a CLI. Fail closed before any effect instead.
  if (config.requiresConfiguredCommand && !cmdOverrides[agent]?.trim()) {
    return null
  }
  const usesQuery = config.promptInjectionMode === 'hermes-query' && Boolean(trimmedPrompt)
  const baseCommand = resolveAgentLaunchCommand({
    agent,
    cmdOverrides,
    platform,
    shell,
    agentArgs: usesQuery ? null : args.agentArgs,
    sessionOptions: args.sessionOptions,
    sessionOptionsOverrideAgentArgs: args.sessionOptionsOverrideAgentArgs,
    isRemote: args.isRemote,
    suppressStartupUpdatePrompt: args.suppressStartupUpdatePrompt
  })
  if (!baseCommand.ok) {
    return null
  }
  const launchCommand =
    agent === 'omp' ? withFreshOmpLaunch(baseCommand.command, shell) : baseCommand.command
  // Hermes query launches splice agentArgs themselves; record them anyway so a resume keeps them.
  const recordedCommand = usesQuery
    ? resolveAgentLaunchCommand({
        agent,
        cmdOverrides,
        platform,
        shell,
        agentArgs: args.agentArgs,
        isRemote: args.isRemote
      })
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
  const quotedPrompt = quoteStartupArg(argvReserved ? `${trimmedPrompt} ` : trimmedPrompt, shell)

  // Windows PTYs type launch lines without script staging, so any raw C0/DEL byte (cmd CR/LF or
  // Ctrl-C/U/ESC/TAB/BS in cmd or PowerShell) edits or aborts the line; deliver post-start instead.
  const windowsUnsafeInlinePrompt =
    (shell === 'cmd' || shell === 'powershell') && hasControlByte(quotedPrompt)
  if (config.promptInjectionMode === 'argv' && !windowsUnsafeInlinePrompt) {
    const promptSeparator = argvPromptSeparator(agent, baseCommand.command, args.agentArgs, shell)
    return {
      agent,
      launchCommand:
        agent === 'omp'
          ? withFreshOmpLaunch(baseCommand.command, shell, `${promptSeparator} ${quotedPrompt}`)
          : `${launchCommand}${promptSeparator} ${quotedPrompt}`,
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

  if (config.promptInjectionMode === 'flag-prompt-interactive' && !windowsUnsafeInlinePrompt) {
    return {
      agent,
      launchCommand: `${launchCommand} --prompt-interactive ${quotedPrompt}`,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(agentEnv ? { env: { ...agentEnv } } : {})
    }
  }

  if (config.promptInjectionMode === 'flag-interactive' && !windowsUnsafeInlinePrompt) {
    return {
      agent,
      launchCommand: `${launchCommand} -i ${quotedPrompt}`,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      ...(agentEnv ? { env: { ...agentEnv } } : {})
    }
  }

  if (config.promptInjectionMode === 'env-carrier') {
    // The prompt rides the spawn environment (the agent's configured draftPromptEnvVar), never the
    // shell command line: quotes, backticks, dollar signs and CRLF are delivered byte-exact with no
    // shell re-parsing. The line stays fixed-length (base command + trailing env-clear fragment),
    // mirroring the draft-launch env pattern; same platform size gate as inline drafts.
    if (!config.draftPromptEnvVar) {
      return null
    }
    // A real CLI with no env-prefill input (workerAdapter declared) must be bridged by the
    // production adapter, which carries the prompt into the CLI's real stdin protocol and passes
    // the user's configured command through ORCA_DOUBAO_CLI-style env. Fail closed when the
    // adapter cannot be resolved: a raw launch would silently ignore the carrier env.
    let adapterLaunch: string | null = null
    if (config.workerAdapter) {
      adapterLaunch = resolveWorkerAdapterLaunch(shell, args.workerAdapterModulePath)
      if (!adapterLaunch) {
        return null
      }
    }
    const clearCarrier = clearEnvCommand(config.draftPromptEnvVar, shell)
    const carrierPlan = {
      agent,
      launchCommand: `${adapterLaunch ?? launchCommand}${commandSeparator(shell)}${clearCarrier}`,
      expectedProcess: config.expectedProcess,
      followupPrompt: null,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      // Verbatim prompt: no trim — leading/trailing whitespace and CRLF are part of the task.
      env: {
        ...agentEnv,
        [config.draftPromptEnvVar]: prompt,
        ...(config.workerAdapter
          ? {
              [config.workerAdapter.cliEnvVar]: launchCommand,
              [config.workerAdapter.shellEnvVar]: shell
            }
          : {})
      }
    }
    if (
      !inlineAgentDraftFitsPlatform({
        command: carrierPlan.launchCommand,
        env: carrierPlan.env,
        platform
      })
    ) {
      return null
    }
    return carrierPlan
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

/** The launch plan is only buildable WITH the prompt (env-carrier): it fails closed on an empty
 *  one, so a caller that has text must hand it over before spawn rather than after readiness. */
export function agentPromptRequiredForLaunch(agent: TuiAgent): boolean {
  return TUI_AGENT_CONFIG[agent].promptInjectionMode === 'env-carrier'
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

export function buildAgentDraftLaunchPlan(args: {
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
  /** Same contract as buildAgentStartupPlan: pre-resolved adapter path, Node side only. */
  workerAdapterModulePath?: string | null
}): AgentDraftLaunchPlan | null {
  const { agent, draft, cmdOverrides, platform } = args
  const shell = resolveStartupShell(platform, args.shell)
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
    const quoted = quoteStartupArg(trimmed, shell)
    if ((shell === 'cmd' || shell === 'powershell') && hasControlByte(quoted)) {
      // Why: Windows PTYs type launch lines directly; raw C0/DEL bytes (or cmd CR/LF) edit/submit the line early.
      return null
    }
    plan = {
      agent,
      launchCommand: `${launchCommand} ${config.draftPromptFlag} ${quoted}`,
      expectedProcess: config.expectedProcess,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      // Why: native draft flags carry user text on argv and must survive rc-file startup.
      ...(agent === 'codex' ? { startupCommandDelivery: 'shell-ready' as const } : {}),
      ...(args.agentEnv ? { env: { ...args.agentEnv } } : {})
    }
  } else if (config.draftPromptEnvVar) {
    // Fail closed for draft mode on an env-carrier CLI (doubao): the worker adapter launches the
    // CLI with `-p -` and feeds ORCA_DOUBAO_PREFILL on stdin, which SUBMITS the text instead of
    // seeding an unsubmitted draft. There is no non-submitting adapter mode, so hand the draft
    // back to the interactive-launch + draftPaste fallback instead of running the adapter.
    if (config.workerAdapter) {
      return null
    }
    let carrierLaunch = launchCommand
    let carrierEnv = args.agentEnv ?? undefined
    const clearVar = clearEnvCommand(config.draftPromptEnvVar, shell)
    plan = {
      agent,
      launchCommand:
        agent === 'omp' && isFreshOmpLaunchCommand(launchCommand)
          ? withOmpDraftCleanup(launchCommand, shell)
          : `${carrierLaunch}${commandSeparator(shell)}${clearVar}`,
      expectedProcess: config.expectedProcess,
      launchConfig,
      ...appliedSessionOptionProps(baseCommand.appliedSessionOptions),
      env: { ...carrierEnv, [config.draftPromptEnvVar]: trimmed }
    }
  }
  if (
    !plan ||
    !inlineAgentDraftFitsPlatform({ command: plan.launchCommand, env: plan.env, platform })
  ) {
    return null
  }
  return plan
}
