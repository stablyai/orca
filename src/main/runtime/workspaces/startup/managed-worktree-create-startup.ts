import { applyRemoteViewerLaunchEnv } from '../../terminal/launch/remote-viewer-launch-env'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  refreshGitBashForConfiguredShell,
  type SetupGitBashProbe
} from '../../../pty/shell-startup/git-bash'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  type buildWorktreeStartupForDraft,
  resolveWorktreeCreateAgentStartup
} from './runtime-worktree-agent-startup'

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

/** What the new workspace's first terminal launches, refusing a disabled agent. */
export async function resolveManagedWorktreeCreateStartup(
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>,
  settings: Partial<
    Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents' | 'terminalWindowsShell'>
  >,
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
  // The CLI sends no setup-only choice, so its agentless creates follow this host's saved default.
  const setupOnly =
    args.setupOnly ??
    (args.cliProvenance !== undefined &&
      settings.defaultTuiAgent === 'blank' &&
      !effectiveStartup &&
      !effectiveCreatedWithAgent)
  return {
    setupOnly,
    effectiveStartup,
    effectiveStartupFollowup,
    startupLaunchRuntime,
    effectiveCreatedWithAgent,
    effectiveDraftPaste,
    gitBashProbe
  }
}
