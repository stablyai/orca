import {
  agentModelRoute,
  launchModelFromArgs,
  withAgentModelRouteCommand
} from '../model-routes/agent-model-routes'
import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  agentLaunchPermissionSettings,
  resolveTuiAgentLaunchEnv
} from '../choices/tui-agent-launch-defaults'
import { resolveStartupShell, type AgentStartupShell } from './tui-agent-startup-shell'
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
    | 'agentModelRoutes'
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
  /** Pass the actual PTY shell; omission is valid only when the Settings shell is what the PTY receives. */
  shell: AgentStartupShell | undefined
  sessionOptions?: Readonly<Record<string, SessionOptionValue>> | undefined
  sessionOptionsYieldToAgentArgs?: boolean
  /** Orca types into this launch after start (worker, automation, handoff), not a user. */
  suppressStartupUpdatePrompt?: boolean
}): AgentStartupPlanInputs {
  const { agent, platform, isRemote, sessionOptions } = args
  const baseSettings = agentLaunchPermissionSettings(agent, args.settings, sessionOptions)
  const shell =
    args.shell ??
    resolveLocalWindowsAgentStartupShell({
      platform,
      isRemote,
      terminalWindowsShell: baseSettings.terminalWindowsShell
    })
  const startupShell = resolveStartupShell(platform, shell)
  const initialOptions = terminalSessionOptionInputs({
    agent,
    settings: baseSettings,
    agentArgs: args.agentArgs,
    sessionOptions,
    yieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
    command: baseSettings.agentCmdOverrides?.[agent],
    extraAgentArgs: args.extraAgentArgs,
    shell: startupShell
  })
  const routedModel =
    typeof initialOptions.sessionOptions?.model === 'string'
      ? initialOptions.sessionOptions.model
      : launchModelFromArgs(agent, initialOptions.agentArgs, startupShell)
  const route = agentModelRoute(baseSettings, agent, routedModel)
  const settings = route
    ? withAgentModelRouteCommand(baseSettings, agent, routedModel)
    : baseSettings
  const options = route
    ? terminalSessionOptionInputs({
        agent,
        settings,
        agentArgs: args.agentArgs,
        sessionOptions,
        yieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
        command: settings.agentCmdOverrides?.[agent],
        extraAgentArgs: args.extraAgentArgs,
        shell: startupShell
      })
    : initialOptions
  const baseEnv = resolveTuiAgentLaunchEnv(agent, settings, platform)
  return {
    agent,
    cmdOverrides: settings.agentCmdOverrides ?? {},
    agentArgs: options.agentArgs ?? null,
    agentEnv: route?.env ? overlayEnvironmentVariables(baseEnv, route.env, platform) : baseEnv,
    platform,
    shell,
    isRemote,
    sessionOptionsOverrideAgentArgs: false,
    ...options,
    ...(args.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {})
  }
}
