import type { StartFixChecksAgentArgs } from './fix-checks-agent-launch-request'
import { fixChecksAgentPlacement, isActiveWorkspaceCopy } from './fix-checks-agent-placement'
import { startAgentLaunchInBackground } from '@/lib/agent-session/launch/new-tab/background-agent-launch'
import { agentActionSender } from '@/lib/workspace/ownership/owner-agent-action'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import {
  resolveChecksActionAgent,
  sourceControlRepoAgentRows
} from '@/lib/source-control/ai/source-control-agent-picker'

import {
  AgentLaunchChoiceCancelled,
  acquireAgentLaunchChoices
} from '../../agent-session/launch/inventory/host-chat-program-acquisition'
import { toast } from 'sonner'
import {
  ensureDetectedAgentsForRepo,
  ensureDetectedAgentsForWorktree,
  type RepoHostFields
} from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { findGithubPrWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { agentTabLaunchStore } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'

import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { launchWorkItemDirect } from '@/lib/workspace/creation/work-item/launch-work-item-direct'
import { readSourceControlLaunchRecipeAgentId } from '#shared/source-control/ai/source-control-launch-agent-selection'
import { resolveRepoWorktreeLaunchPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { useAppStore } from '@/store/index'
import {
  findRepoOfTwinSafeWorktree,
  repoMatchesHostIdentity
} from '@/store/repos/repo-host-identity'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveSourceControlActionRecipe } from '#shared/source-control/ai/source-control-ai-operation-policy'
import {
  type SourceControlActionRecipe,
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  renderSourceControlActionCommandTemplate
} from '#shared/source-control/ai/recipes/source-control-ai-actions'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'
import { projectSourceControlActionLaunch } from '#shared/source-control/ai/recipes/source-control-action-launch-preferences'

type SavedAgentOverrideResult =
  | { kind: 'agent'; agent: TuiAgent }
  | { kind: 'launch-default' }
  | { kind: 'blocked' }

async function resolveSavedAgentOverride(
  savedAgentId: () => TuiAgent | null | undefined,
  repo: (RepoHostFields & { id: string }) | null,
  workspace: ProspectiveWorkspace,
  preferencesPromise: Promise<AgentLaunchPreferences>,
  recipe: SourceControlActionRecipe
): Promise<SavedAgentOverrideResult> {
  if (!savedAgentId()) {
    return { kind: 'launch-default' }
  }
  const pendingAgents = ensureDetectedAgentsForRepo(useAppStore.getState(), repo ?? {}, {
    wakeWslDistro: true
  })
  // Paired installation can only be checked after its workspace exists.
  const [choices, preferences] = await Promise.all([
    pendingAgents ? acquireAgentLaunchChoices(workspace, () => pendingAgents) : null,
    preferencesPromise
  ])
  const detected = choices?.detected ?? null
  const current = useAppStore.getState()
  const savedAgent = savedAgentId()
  if (!savedAgent) {
    return { kind: 'launch-default' }
  }
  const available = pendingAgents
    ? resolveChecksActionAgent(
        current,
        'fixChecks',
        repo?.id,
        workspace,
        detected,
        preferences,
        recipe
      ) === savedAgent
    : isTuiAgentEnabled(savedAgent, preferences.disabledTuiAgents)
  if (!available) {
    toast.error(
      translate(
        'auto.lib.fix.checks.agent.launch.4c7f783a7a',
        'Saved checks agent is not available on this workspace host.'
      )
    )
    return { kind: 'blocked' }
  }
  return { kind: 'agent', agent: savedAgent }
}

async function pickExistingWorktreeAgent(
  { id: worktreeId, repoId }: { id: string; repoId: string },
  recipe: SourceControlActionRecipe,
  workspaceExecutionHostId?: ExecutionHostId
): Promise<TuiAgent | null> {
  const workspace = worktreeLaunchWorkspace(worktreeId)
  const getState = () => {
    const state = useAppStore.getState()
    return state.activeWorktreeId === worktreeId &&
      state.activeWorkspaceExecutionHostId === workspaceExecutionHostId
      ? state
      : agentTabLaunchStore(state, { worktreeId, workspaceExecutionHostId })
  }
  const detect = () =>
    ensureDetectedAgentsForWorktree(getState(), worktreeId, { wakeWslDistro: true })
  const [choices, preferences] = await Promise.all([
    acquireAgentLaunchChoices(workspace, detect, undefined, false, getState),
    ensureAgentLaunchPreferences(getState(), workspace)
  ])
  const agent = resolveChecksActionAgent(
    getState(),
    'fixChecks',
    repoId,
    workspace,
    choices.detected,
    preferences,
    recipe
  )
  if (!agent) {
    const savedAgent = readSourceControlLaunchRecipeAgentId(recipe)
    toast.error(
      savedAgent
        ? translate(
            'auto.lib.fix.checks.agent.launch.4c7f783a7a',
            'Saved checks agent is not available on this workspace host.'
          )
        : translate(
            'auto.lib.fix.checks.agent.launch.2ebf794906',
            'No enabled AI agent was detected on this workspace host.'
          )
    )
  }
  return agent
}

type FixChecksLaunch = StartFixChecksAgentArgs & {
  ownerHostId?: ExecutionHostId
  requestId?: string
}

function findLaunchRepo(
  repos: readonly Repo[],
  args: FixChecksLaunch,
  targetWorktree: Parameters<typeof findRepoOfTwinSafeWorktree>[1] | undefined
): Repo | null {
  if (targetWorktree) {
    return findRepoOfTwinSafeWorktree(repos, targetWorktree) ?? null
  }
  const hostId = args.ownerHostId ?? args.workspaceHostId
  if (hostId) {
    const matches = repos.filter((entry) => repoMatchesHostIdentity(entry, args.repoId, hostId))
    return matches.length === 1 ? matches[0] : null
  }
  const matches = repos.filter((entry) => entry.id === args.repoId)
  return matches.length === 1 ? matches[0] : null
}

function legacyHostlessWorktreeMatchesHost(
  repos: readonly Repo[],
  worktree: { repoId: string; hostId?: string; runtimeOwnerEnvironmentId?: string },
  hostId: ExecutionHostId
): boolean {
  if (worktree.hostId || worktree.runtimeOwnerEnvironmentId?.trim()) {
    return false
  }
  const rows = getIndexedReposById(repos, worktree.repoId)
  return rows.length === 1 && getRepoExecutionHostId(rows[0]) === hostId
}

export function startFixChecksAgent(args: FixChecksLaunch): Promise<boolean> {
  return launchFixChecksAgent(args).catch((error) => {
    if (
      error instanceof AgentLaunchChoiceCancelled ||
      (error instanceof DOMException && error.name === 'AbortError')
    ) {
      return false
    }
    throw error
  })
}

async function launchFixChecksAgent(args: FixChecksLaunch): Promise<boolean> {
  const store = useAppStore.getState()
  const launchHostId = args.ownerHostId ?? args.workspaceHostId
  const attachedWorkspace =
    args.worktreeId || !args.item
      ? null
      : findGithubPrWorkspaceAttachment(
          launchHostId
            ? store
                .allWorktrees()
                .filter(
                  (worktree) =>
                    worktreeOwnerMatchesHost(worktree, launchHostId) ||
                    legacyHostlessWorktreeMatchesHost(store.repos, worktree, launchHostId)
                )
            : store.allWorktrees(),
          args.repoId,
          args.item.number,
          args.item.url
        )
  const targetWorktreeId = args.worktreeId ?? attachedWorkspace?.id ?? null
  const hostId = targetWorktreeId
    ? (launchHostId ??
      (attachedWorkspace
        ? attachedWorkspace.hostId
        : (getResolvedExecutionHostIdForWorktree(store, targetWorktreeId) ?? undefined)))
    : undefined
  const targetWorktree = targetWorktreeId
    ? (attachedWorkspace ?? (hostId && store.getKnownWorktreeById(targetWorktreeId, hostId)))
    : undefined
  const repo = findLaunchRepo(store.repos, args, targetWorktree)
  const recipe = structuredClone(
    resolveSourceControlActionRecipe({
      settings: store.settings,
      repo,
      actionId: 'fixChecks'
    })
  )
  const savedAgentId = () => readSourceControlLaunchRecipeAgentId(recipe)
  const commandInput = (): string => {
    const prompt = renderSourceControlActionCommandTemplate(
      recipe.commandInputTemplate ?? DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.fixChecks,
      { basePrompt: args.basePrompt }
    ).trim()
    if (!prompt) {
      toast.error(
        translate(
          'auto.lib.fix.checks.agent.launch.9f00d7df0c',
          'Fix checks prompt is empty. Update Source Control AI settings.'
        )
      )
    }
    return prompt
  }

  if (targetWorktreeId) {
    if (!targetWorktree) {
      toast.error(
        translate(
          'auto.lib.fix.checks.agent.launch.dfb4dd7c00',
          'Unable to find the workspace attached to these checks.'
        )
      )
      return false
    }
    const send = !args.ownerHostId && agentActionSender(targetWorktreeId, hostId)
    if (send) {
      return send({ action: 'fix-checks', repoId: args.repoId, basePrompt: args.basePrompt })
    }
    const agent = await pickExistingWorktreeAgent(targetWorktree, recipe, hostId)
    const prompt = agent ? commandInput() : ''
    if (!agent || !prompt) {
      return false
    }
    // Why: the agent runs on the workspace's execution host, so its OS decides quoting (#27971).
    const latestStore = useAppStore.getState()
    const targetRepo = findRepoOfTwinSafeWorktree(latestStore.repos, targetWorktree) ?? null
    const launchPlatform = targetRepo
      ? resolveRepoWorktreeLaunchPlatform(
          latestStore,
          readRuntimeStatuses(),
          targetRepo,
          targetWorktree
        )
      : undefined
    const { commandInput: projectedPrompt, ...projection } = projectSourceControlActionLaunch(
      recipe,
      agent,
      { renderedPrompt: prompt, settings: store.settings }
    )
    const inBackground = args.isStillOnPage
      ? !args.isStillOnPage()
      : args.keepsViewIfLeft === true && !isActiveWorkspaceCopy(targetWorktreeId, hostId)
    const result = launchAgentInNewTabWithOutcome({
      requestId: args.requestId ?? createNonSecureContextUuid(),
      workspaceExecutionHostId: hostId,
      agent,
      worktreeId: targetWorktreeId,
      groupId: args.groupId ?? targetWorktreeId,
      prompt: projectedPrompt,
      ...projection,
      promptDelivery: 'submit-after-ready',
      launchPlatform,
      launchSource: args.launchSource,
      ...fixChecksAgentPlacement({ agent, worktreeId: targetWorktreeId, hostId, inBackground })
    })
    if (!result || 'refused' in result) {
      return false
    }
    if (inBackground) {
      return startAgentLaunchInBackground(result, targetWorktreeId)
    }
    if (result.surface.kind === 'local-terminal') {
      focusTerminalTabSurface(result.surface.tabId)
    }
    return true
  }

  if (!args.item || !args.openModalFallback) {
    toast.error(
      translate(
        'auto.lib.fix.checks.agent.launch.027228a06b',
        'Unable to find a workspace for these checks.'
      )
    )
    return false
  }
  if (!repo) {
    args.openModalFallback()
    return false
  }

  const { target } = sourceControlRepoAgentRows(repo)
  const workspace = typeof target === 'string' ? worktreeLaunchWorkspace(target) : target.workspace
  const preferences = ensureAgentLaunchPreferences(store, workspace)
  const [agentOverride, agentLaunchPreferences] = await Promise.all([
    resolveSavedAgentOverride(savedAgentId, repo, workspace, preferences, recipe),
    preferences
  ])
  const prompt = agentOverride.kind === 'blocked' ? '' : commandInput()
  if (!prompt) {
    return false
  }

  const result = await launchWorkItemDirect({
    item: { ...args.item, pasteContent: prompt },
    repoId: args.repoId,
    ...(launchHostId ? { ownerHostId: launchHostId } : {}),
    agentLaunchPreferences,
    launchSource: args.launchSource,
    telemetrySource: args.telemetrySource,
    promptDelivery: 'submit-after-ready',
    resolveLaunchInputs: (agent) =>
      projectSourceControlActionLaunch(recipe, agent, {
        renderedPrompt: prompt,
        settings: store.settings
      }),
    ...(agentOverride.kind === 'agent' ? { agentOverride: agentOverride.agent } : {}),
    openModalFallback: args.openModalFallback,
    onSetupRequired: args.onSetupRequired
  })
  return result === true
}
