import { applyRemoteViewerLaunchEnv } from '../../terminal/launch/remote-viewer-launch-env'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  refreshGitBashForConfiguredShell,
  type SetupGitBashProbe
} from '../../../pty/shell-startup/git-bash'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { buildWorktreeStartupForDraft } from './runtime-worktree-agent-startup'
import { resolveWorktreeCreateAgentStartup } from './runtime-worktree-create-agent-startup'

type StartupBuilders = {
  agent: Parameters<typeof resolveWorktreeCreateAgentStartup>[1]
  draft: (
    draft: string,
    requestedAgent?: TuiAgent,
    launchSource?: string,
    inputs?: Pick<
      RuntimeManagedWorktreeCreateArgs,
      'createdWithAgent' | 'startupAgentArgs' | 'startupSessionOptions' | 'startupLaunchPreferences'
    >
  ) => ReturnType<typeof buildWorktreeStartupForDraft>
}

/** The launch inputs a new workspace's agent adds: its base ref and the launch's account env. */
export type WorkspaceAgentLaunchContext = {
  accountEnv?: Record<string, string>
  baseRef?: string | undefined
}

type AgentBuilderArgs = Parameters<StartupBuilders['agent']>
type WorkspaceAgentBuilder = (
  agent: AgentBuilderArgs[0],
  prompt: AgentBuilderArgs[1],
  preferences: AgentBuilderArgs[2],
  inputs: AgentBuilderArgs[3] & WorkspaceAgentLaunchContext
) => ReturnType<StartupBuilders['agent']>

/** Builders whose agent also gets the new workspace's base ref and the launch's account env. */
export function withWorkspaceAgentContext(
  args: Pick<RuntimeManagedWorktreeCreateArgs, 'baseBranch' | 'startupAccountEnv'>,
  build: Omit<StartupBuilders, 'agent'> & { agent: WorkspaceAgentBuilder }
): StartupBuilders {
  const accountEnv = args.startupAccountEnv ? { accountEnv: args.startupAccountEnv } : {}
  return {
    ...build,
    agent: (agent, prompt, preferences, inputs) =>
      build.agent(agent, prompt, preferences, {
        ...inputs,
        baseRef: args.baseBranch,
        ...accountEnv
      })
  }
}

/** What the new workspace's first terminal launches, refusing a disabled agent. */
export async function resolveManagedWorktreeCreateStartup(
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>,
  settings: Partial<Pick<GlobalSettings, 'disabledTuiAgents' | 'terminalWindowsShell'>>,
  build: StartupBuilders,
  sharedGitBashProbe?: SetupGitBashProbe
) {
  const { disabledTuiAgents } = settings
  // A caller's own startup command is already quoted for the shell it last knew about.
  const gitBashProbe = args.startup
    ? undefined
    : (sharedGitBashProbe ??
      (await refreshGitBashForConfiguredShell(settings.terminalWindowsShell)))
  const requestedAgent = args.startupAgent ?? args.createdWithAgent
  const requestedAgentEnabled =
    requestedAgent !== undefined ? isTuiAgentEnabled(requestedAgent, disabledTuiAgents) : false
  if ((args.startup || args.startupAgent) && requestedAgent && !requestedAgentEnabled) {
    throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
  }
  if (
    args.startup &&
    args.startupDraftPaste &&
    !isTuiAgentEnabled(args.startupDraftPaste.agent, disabledTuiAgents)
  ) {
    throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
  }
  const agentStartup = args.startupDraft
    ? null
    : await resolveWorktreeCreateAgentStartup(args, build.agent)
  const draftStartup =
    !args.startup && !agentStartup && args.startupDraft
      ? await build.draft(
          args.startupDraft,
          args.startupDraftAgent ?? requestedAgent,
          args.startupLaunchSource,
          args
        )
      : null
  const resolvedStartupBase = args.startup ?? agentStartup?.startup ?? draftStartup?.startup
  const resolvedStartup =
    !args.startup && draftStartup && args.startupAccountEnv
      ? {
          ...draftStartup.startup,
          env: { ...draftStartup.startup.env, ...args.startupAccountEnv }
        }
      : resolvedStartupBase
  const effectiveStartup = resolvedStartup
    ? applyRemoteViewerLaunchEnv(
        resolvedStartup,
        args.terminalImageViewerSupported,
        resolvedStartup.launchAgent ??
          args.startupAgent ??
          args.createdWithAgent ??
          agentStartup?.agent ??
          draftStartup?.agent
      )
    : undefined
  const effectiveStartupFollowup = agentStartup?.followup
  const startupLaunchRuntime = args.startup
    ? undefined
    : (agentStartup ?? draftStartup)?.launchRuntime
  const effectiveCreatedWithAgent = args.startup
    ? args.createdWithAgent
    : (agentStartup?.agent ??
      draftStartup?.agent ??
      (requestedAgentEnabled ? requestedAgent : undefined))
  const effectiveDraftPaste = args.startupDraftPaste ?? draftStartup?.draftPaste
  return {
    effectiveStartup,
    effectiveStartupFollowup,
    startupLaunchRuntime,
    effectiveCreatedWithAgent,
    effectiveDraftPaste,
    gitBashProbe
  }
}
