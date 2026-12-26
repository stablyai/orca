import { toAgentSessionOptions } from '../../session-construction/agent-session/agent-session-launch-options'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import type { PlanVibeCatalogCheck } from '../../terminal/launch/mistral-vibe/vibe-terminal-model'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { vibeWorktreeStartupEnv } from '../../terminal/launch/mistral-vibe/vibe-worktree-startup'
import type { WorktreeStartupPlans } from './worktree-startup-plans'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { applyRemoteViewerLaunchEnv } from '../../terminal/launch/remote-viewer-launch-env'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  refreshGitBashForConfiguredShell,
  type SetupGitBashProbe
} from '../../../pty/shell-startup/git-bash'
import {
  buildWorktreeStartupForAgent,
  buildWorktreeStartupForDraft,
  resolveWorktreeCreateAgentStartup
} from './runtime-worktree-agent-startup'

/** What the new workspace's first terminal launches, refusing a disabled agent. */
export async function resolveManagedWorktreeCreateStartup(
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>,
  environment: StartupEnvironment,
  sharedGitBashProbe?: SetupGitBashProbe,
  earlyCatalogCwd?: () => Promise<string | undefined>
) {
  const { disabledTuiAgents } = environment.settings
  let destinationCheckEnv: Record<string, string> | undefined
  const planVibeCatalogCheck: PlanVibeCatalogCheck = async (check, selection) => {
    const root = environment.launchScope?.path ?? environment.repo.path
    await check(
      earlyCatalogCwd ? await earlyCatalogCwd() : await knownVibeLaunchCwd(root, args.startupCwd)
    )
    destinationCheckEnv = vibeWorktreeStartupEnv(selection)
    args.onStartupModelEnv?.(destinationCheckEnv)
  }
  const startupEnvironment = {
    ...environment,
    planVibeCatalogCheck,
    toSessionOptions: toAgentSessionOptions
  }
  // A caller's own startup command is already quoted for the shell it last knew about.
  const gitBashProbe = args.startup
    ? undefined
    : (sharedGitBashProbe ??
      (await refreshGitBashForConfiguredShell(environment.settings.terminalWindowsShell)))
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
    : await resolveWorktreeCreateAgentStartup(args, (agent, prompt, launchPreferences, inputs) =>
        environment.forAgent
          ? environment.forAgent(agent, prompt, launchPreferences, {
              ...inputs,
              planVibeCatalogCheck
            })
          : buildWorktreeStartupForAgent({
              ...startupEnvironment,
              ...inputs,
              agent,
              prompt,
              launchPreferences
            })
      )
  const draftAgent = args.startupDraftAgent ?? requestedAgent
  const draftStartup =
    !args.startup && !agentStartup && args.startupDraft
      ? await buildWorktreeStartupForDraft({
          ...startupEnvironment,
          draft: args.startupDraft,
          requestedAgent: draftAgent,
          launchSource: args.startupLaunchSource,
          originalAgent: args.createdWithAgent ?? draftAgent,
          accountEnv: args.startupAccountEnv,
          startupCwd: args.startupCwd,
          signal: args.signal,
          agentArgs: args.startupAgentArgs,
          sessionOptions:
            args.startupSessionOptions ?? toAgentSessionOptions(args.startupLaunchPreferences)
        })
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
  if (effectiveStartup && destinationCheckEnv) {
    effectiveStartup.env = { ...effectiveStartup.env, ...destinationCheckEnv }
    effectiveStartup.launchAgent = 'mistral-vibe'
  }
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

type StartupEnvironment = Pick<
  Parameters<typeof buildWorktreeStartupForAgent>[0],
  'repo' | 'settings' | 'launchScope' | 'getLaunchRuntime'
> & {
  forAgent?: ReturnType<typeof bindCreateAgentPlan>
}

function bindCreateAgentPlan(plans: WorktreeStartupPlans, repo: Repo) {
  return plans.forAgent.bind(plans, repo)
}

async function knownVibeLaunchCwd(root: string, requested?: string): Promise<string | undefined> {
  const cwd = resolveTerminalStartupCwd(root, requested) ?? root
  // A missing requested directory may fall back at spawn. Defer until that choice is made.
  return (await stat(cwd).catch(() => null))?.isDirectory() ? cwd : undefined
}

/** The host can refuse early for a known cwd or an account-wide catalog. A fresh spawn decides in the destination. */
export async function resolveCreatedWorktreeStartup(
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  store: RuntimeStore,
  plans: WorktreeStartupPlans
) {
  const { startupCwd } = args
  return resolveManagedWorktreeCreateStartup(
    args,
    {
      repo,
      settings: store.getSettings(),
      getLaunchRuntime: (agent) => plans.resolveLaunchRuntime(repo, agent),
      forAgent: bindCreateAgentPlan(plans, repo)
    },
    undefined,
    async () => {
      const cwd = startupCwd?.trim()
      if (
        cwd &&
        (process.platform === 'win32' ? isWindowsAbsolutePathLike(cwd) : isAbsolute(cwd))
      ) {
        return knownVibeLaunchCwd(cwd)
      }
      if (isFolderRepo(repo)) {
        const { resolveProjectPrimaryMembersForWorktree } =
          await import('../task-folder/project-worktree-companion-members')
        if (!resolveProjectPrimaryMembersForWorktree(store, repo)) {
          return knownVibeLaunchCwd(repo.path, cwd)
        }
      }
      return undefined
    }
  )
}
