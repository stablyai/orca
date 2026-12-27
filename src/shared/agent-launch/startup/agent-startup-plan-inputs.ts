import type { GlobalSettings } from '../../settings/global-settings-types'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  agentLaunchPermissionSettings,
  resolveTuiAgentLaunchEnv
} from '../choices/tui-agent-launch-defaults'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import {
  CopilotCommandConflict,
  renderMergedAgentArgs,
  withCopilotWorkerContext
} from './automation-extra-agent-args'
import { structuredAgentCommandPlan } from './tui-agent-launch-command-override'
import type { CopilotContext } from '../permissions/copilot-launch-option-names'
import { terminalSessionOptionInputs } from './tui-agent-launch-command'
import { resolveLocalWindowsAgentStartupShell } from '../../shell/launch/windows-terminal-shell'

/** The settings slice a launch reads; hosts pass their whole `GlobalSettings` row. */
export type AgentStartupSettings = Partial<
  Pick<
    GlobalSettings,
    | 'agentCmdOverrides'
    | 'agentDefaultArgs'
    | 'agentLaunchChoices'
    | 'agentDefaultEnv'
    | 'agentPermissionDefault'
    | 'agentPermissionOverrides'
    | 'terminalWindowsShell'
  >
>

/** Exactly the `buildAgentStartupPlan` / `buildAgentDraftLaunchPlan` inputs that settings decide. */
export type AgentStartupPlanInputs = {
  agent: TuiAgent
  cmdOverrides: Partial<Record<TuiAgent, string>>
  agentArgs: string | null
  agentEnv: Record<string, string>
  platform: NodeJS.Platform
  shell: AgentStartupShell | undefined
  isRemote: boolean
  sessionOptions?: Record<string, SessionOptionValue>
  listedEfforts?: readonly string[]
  sessionOptionsOverrideAgentArgs: boolean
  suppressStartupUpdatePrompt?: boolean
  /** The host's agy settings open Agent View on Start for this launch on a local, non-Windows host. */
  antigravityAgentViewOnStart?: true
}

/** Share settings-to-launch mapping so hosts cannot omit precedence flags and let configured args override explicit model picks. Keep host, actual PTY shell and launch overrides as parameters. */
export function resolveAgentStartupPlanInputs(args: {
  agent: TuiAgent
  settings: AgentStartupSettings
  platform: NodeJS.Platform
  isRemote: boolean
  /** Replaces the configured default args for this launch; `null` is "no arguments". */
  agentArgs?: string | null
  /** An automation's saved extras, merged over the resolved args; invalid extras throw. */
  extraAgentArgs?: string
  copilotContext?: CopilotContext
  /** Pass the actual PTY shell; omission is valid only when the Settings shell is what the PTY receives. */
  shell: AgentStartupShell | undefined
  sessionOptions?: Readonly<Record<string, SessionOptionValue>> | undefined
  /** `AgentLaunchPreferences.listedEfforts`, which admitted the requested effort. */
  listedEfforts?: readonly string[]
  sessionOptionsYieldToAgentArgs?: boolean
  /** Orca types into this launch after start (worker, automation, handoff), not a user. */
  suppressStartupUpdatePrompt?: boolean
}): AgentStartupPlanInputs {
  const { agent, platform, isRemote, sessionOptions } = args
  const settings = agentLaunchPermissionSettings(agent, args.settings, sessionOptions)
  const shell =
    args.shell ??
    resolveLocalWindowsAgentStartupShell({
      platform,
      isRemote,
      terminalWindowsShell: settings.terminalWindowsShell
    })
  const quotingShell = resolveStartupShell(platform, shell)
  const options = terminalSessionOptionInputs({
    agent,
    settings,
    agentArgs: args.agentArgs,
    sessionOptions,
    yieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
    command: settings.agentCmdOverrides?.[agent],
    extraAgentArgs: args.extraAgentArgs,
    shell: quotingShell
  })
  if (agent === 'copilot' && args.copilotContext) {
    const saved = tokenizeStartupCommand(options.agentArgs ?? '', quotingShell)
    const configured = settings.agentCmdOverrides?.copilot?.trim() ?? ''
    const command = tokenizeStartupCommand(configured, quotingShell)
    if (
      !command.ok ||
      (configured && !structuredAgentCommandPlan(configured, platform)) ||
      command.spans.some((span) => span.divergesFromShell || span.shellExpands)
    ) {
      throw new CopilotCommandConflict('Check the saved GitHub Copilot Command for shell syntax.')
    }
    if (!saved.ok) {
      throw new Error('Cannot apply --context to invalid Copilot Arguments.')
    }
    const merged = renderMergedAgentArgs(
      withCopilotWorkerContext(saved.tokens, args.copilotContext, command.tokens),
      quotingShell
    )
    if (!merged.ok) {
      throw new Error(merged.error)
    }
    options.agentArgs = merged.agentArgs
  }
  return {
    agent,
    cmdOverrides: settings.agentCmdOverrides ?? {},
    agentArgs: options.agentArgs ?? null,
    agentEnv: resolveTuiAgentLaunchEnv(agent, settings, platform),
    platform,
    shell,
    isRemote,
    sessionOptionsOverrideAgentArgs: false,
    ...options,
    ...(args.listedEfforts ? { listedEfforts: args.listedEfforts } : {}),
    ...(args.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {})
  }
}
