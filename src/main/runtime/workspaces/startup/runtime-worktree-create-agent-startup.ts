import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type { WorktreeStartupFollowup } from './runtime-worktree-agent-startup'

type BuiltWorktreeStartup = {
  agent: TuiAgent
  startup: WorktreeStartupLaunch
  followup?: WorktreeStartupFollowup
  launchRuntime: AgentLaunchRuntime | Error
}

export async function resolveWorktreeCreateAgentStartup(
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>,
  build: (
    agent: TuiAgent,
    prompt: string | undefined,
    preferences: AgentLaunchPreferences | undefined,
    inputs: {
      agentArgs?: string | null
      sessionOptions?: Readonly<Record<string, SessionOptionValue>>
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      launchSource?: string
      onPromptCarry?: (carried: boolean) => void
      forceLine?: true
    }
  ) => Promise<BuiltWorktreeStartup> | BuiltWorktreeStartup
) {
  if (args.startup || !args.startupAgent) {
    return null
  }
  const built = await build(args.startupAgent, args.startupPrompt, args.startupLaunchPreferences, {
    ...(args.startupAgentArgs !== undefined ? { agentArgs: args.startupAgentArgs } : {}),
    ...(args.startupSessionOptions ? { sessionOptions: args.startupSessionOptions } : {}),
    ...(args.startupExtraAgentArgs ? { extraAgentArgs: args.startupExtraAgentArgs } : {}),
    ...(args.startupSuppressUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
    ...(args.startupLaunchSource ? { launchSource: args.startupLaunchSource } : {}),
    ...(args.onStartupPromptCarry ? { onPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.startupPromptCarry === 'force-line' ? { forceLine: true as const } : {})
  })
  return args.startupAccountEnv
    ? {
        ...built,
        startup: { ...built.startup, env: { ...built.startup.env, ...args.startupAccountEnv } }
      }
    : built
}
