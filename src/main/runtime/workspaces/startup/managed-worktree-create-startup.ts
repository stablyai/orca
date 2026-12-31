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

/** Only defer final git-worktree startup planning when host folder permission rules exist. */
export function shouldDeferManagedWorktreeStartupForFolderRules(args: {
  isFolderRepo: boolean
  hasPrebuiltStartup: boolean
  hasStartupTarget: boolean
  agentPermissionFolders: GlobalSettings['agentPermissionFolders'] | undefined
}): boolean {
  return (
    !args.isFolderRepo &&
    !args.hasPrebuiltStartup &&
    args.hasStartupTarget &&
    Object.keys(args.agentPermissionFolders ?? {}).length > 0
  )
}

function resolveAppliedStartupAgentArgs(
  hasPrebuiltStartup: boolean,
  agentStartup: { appliedAgentArgs?: string | null; appliedExtraAgentArgs?: string } | null,
  draftStartup: { appliedAgentArgs?: string | null } | null
): {
  effectiveAppliedAgentArgs: string | null | undefined
  effectiveAppliedExtraAgentArgs: string | undefined
} {
  if (hasPrebuiltStartup) {
    return { effectiveAppliedAgentArgs: undefined, effectiveAppliedExtraAgentArgs: undefined }
  }
  return {
    effectiveAppliedAgentArgs: agentStartup
      ? agentStartup.appliedAgentArgs
      : draftStartup?.appliedAgentArgs,
    effectiveAppliedExtraAgentArgs: agentStartup?.appliedExtraAgentArgs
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
  const appliedArgs = resolveAppliedStartupAgentArgs(
    Boolean(args.startup),
    agentStartup,
    draftStartup
  )
  return {
    effectiveStartup,
    effectiveStartupFollowup,
    startupLaunchRuntime,
    effectiveCreatedWithAgent,
    effectiveDraftPaste,
    ...appliedArgs,
    gitBashProbe
  }
}

export type ResolvedManagedWorktreeCreateStartup = Awaited<
  ReturnType<typeof resolveManagedWorktreeCreateStartup>
>

const DISABLED_AGENT_STARTUP_SKIPPED_WARNING =
  'Selected agent is disabled. Startup terminal was skipped.'

function skippedDeferredStartup(initialStartup: ResolvedManagedWorktreeCreateStartup): {
  startup: ResolvedManagedWorktreeCreateStartup
  warning: string
} {
  return {
    startup: {
      effectiveStartup: undefined,
      effectiveStartupFollowup: undefined,
      startupLaunchRuntime: undefined,
      effectiveCreatedWithAgent: initialStartup.effectiveCreatedWithAgent,
      effectiveDraftPaste: undefined,
      effectiveAppliedAgentArgs: undefined,
      effectiveAppliedExtraAgentArgs: undefined,
      gitBashProbe: initialStartup.gitBashProbe
    },
    warning: DISABLED_AGENT_STARTUP_SKIPPED_WARNING
  }
}

/**
 * Re-plans startup against the actual created worktree path while keeping the selected agent
 * consistent with pass 1. If updated settings disable that agent after checkout exists, skips
 * terminal startup with a warning instead of aborting registration or switching to another agent.
 */
export async function resolveDeferredManagedWorktreeStartup(params: {
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>
  initialStartup: ResolvedManagedWorktreeCreateStartup
  latestSettings: Partial<Pick<GlobalSettings, 'disabledTuiAgents' | 'terminalWindowsShell'>>
  build: StartupBuilders
}): Promise<{ startup: ResolvedManagedWorktreeCreateStartup; warning?: string }> {
  const { args, initialStartup, latestSettings, build } = params
  const selectedAgent = initialStartup.effectiveCreatedWithAgent
  if (!initialStartup.effectiveStartup && !selectedAgent) {
    return { startup: initialStartup }
  }
  if (selectedAgent && !isTuiAgentEnabled(selectedAgent, latestSettings.disabledTuiAgents)) {
    return skippedDeferredStartup(initialStartup)
  }
  const pinnedArgs =
    selectedAgent && args.startupDraft ? { ...args, startupDraftAgent: selectedAgent } : args
  try {
    const replanned = await resolveManagedWorktreeCreateStartup(
      pinnedArgs,
      latestSettings,
      build,
      initialStartup.gitBashProbe
    )
    if (selectedAgent && replanned.effectiveCreatedWithAgent !== selectedAgent) {
      return skippedDeferredStartup(initialStartup)
    }
    return { startup: replanned }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Selected agent is disabled.')) {
      return skippedDeferredStartup(initialStartup)
    }
    throw error
  }
}
