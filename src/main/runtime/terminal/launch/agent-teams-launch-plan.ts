import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import {
  addClaudeTeammateModeAuto,
  addClaudeTeammateModeInProcess,
  keepClaudeTeammatesInProcess,
  withClaudeTeammatesInProcess,
  withoutClaudeTeamEnv,
  type ClaudeAgentTeamsMode
} from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import type { TerminalCreateOptions } from './terminal-create-options'
import { buildClaudeAgentTeamsLaunchPlan } from './claude-agent-teams-shim-env'
import {
  inferCapturedClaudeAgentTeamsMode,
  withRecordedClaudeAccount
} from './runtime-agent-launch-resolution'

export async function buildRuntimeAgentTeamsLaunchPlan(input: {
  launch: Pick<
    TerminalCreateOptions,
    | 'launchConfig'
    | 'command'
    | 'claudeAgentTeamsSourceCommand'
    | 'claudeAccountId'
    | 'launchClaudeAccountId'
    | 'launchAgent'
  >
  claudeAgentTeamsMode?: ClaudeAgentTeamsMode
  /** The account this launch is pinned to, whichever setting pinned it. */
  pinnedClaudeAccountId: string | undefined
  launchEnv: Record<string, string>
  adoptedBeforeLaunch:
    | boolean
    | Awaited<ReturnType<NonNullable<RuntimePtyController['adoptStablePane']>>>
    | undefined
  createTeamEnv: (shimDir: string, shimBin: string) => Record<string, string>
}): Promise<{
  plan: Awaited<ReturnType<typeof buildClaudeAgentTeamsLaunchPlan>> | undefined
  sequencedStartupCommand?: string
  launchEnv: Record<string, string>
  effectiveLaunchConfig: TerminalCreateOptions['launchConfig']
}> {
  const { launch } = input
  // Why named, never spread: a spread reads every launch getter, before the caller has captured its spawn state.
  const args = {
    ...input,
    launchConfig: launch.launchConfig,
    command: launch.command,
    claudeAgentTeamsSourceCommand: launch.claudeAgentTeamsSourceCommand
  }
  const sourceCommand =
    args.claudeAgentTeamsSourceCommand?.trim() || args.command?.trim() || undefined
  const capturedMode = inferCapturedClaudeAgentTeamsMode(
    args.launchConfig,
    sourceCommand,
    args.claudeAgentTeamsMode
  )
  // Why: a native-pane teammate is its own terminal, which nothing ties to its leader's account.
  const keepsInProcess = Boolean(args.pinnedClaudeAccountId) && capturedMode === 'native-panes-shim'
  const mode = keepsInProcess ? 'in-process' : capturedMode
  const launchConfig =
    keepsInProcess && args.launchConfig
      ? withClaudeTeammatesInProcess(args.launchConfig)
      : args.launchConfig
  const launchEnv = keepsInProcess ? withoutClaudeTeamEnv(args.launchEnv) : args.launchEnv
  const plan = args.adoptedBeforeLaunch
    ? undefined
    : await buildClaudeAgentTeamsLaunchPlan({
        command:
          keepsInProcess && sourceCommand
            ? keepClaudeTeammatesInProcess(sourceCommand)
            : sourceCommand,
        mode,
        baseEnv: { ...process.env, ...launchEnv },
        createTeamEnv: args.createTeamEnv
      })
  const sequencedStartupCommand =
    plan && sourceCommand && args.command && sourceCommand !== args.command
      ? plan.command
      : undefined
  const effectiveLaunchConfig =
    launchConfig && plan
      ? {
          ...launchConfig,
          agentCommand: launchConfig.agentCommand
            ? mode === 'in-process' || process.platform === 'win32'
              ? addClaudeTeammateModeInProcess(launchConfig.agentCommand)
              : addClaudeTeammateModeAuto(launchConfig.agentCommand)
            : plan.command,
          agentEnv: { ...launchConfig.agentEnv, ...plan.env }
        }
      : launchConfig
  return {
    plan,
    sequencedStartupCommand,
    launchEnv,
    effectiveLaunchConfig: withRecordedClaudeAccount(effectiveLaunchConfig, launch)
  }
}
