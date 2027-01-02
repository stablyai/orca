import {
  agentLaunchRecoveryMessage,
  notifyAgentLaunchFailure
} from '@/lib/agent-session/launch/failure/agent-launch-failure'
import type { DirectWorkItemLaunchResult } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { launchWorkItemDirect } from '@/lib/workspace/creation/work-item/launch-work-item-direct'
import { buildPullRequestFixChecksPrompt } from '@/lib/source-control/checks/pull-request-fix-checks-prompt'
import type { SourceControlAiWriteTarget } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import { saveSourceControlAiActionRecipeForTarget } from '../../right-sidebar/source-control/ai/recipe-persistence'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '#shared/source-control/ai/recipes/source-control-ai-actions'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'

type StoreState = ReturnType<typeof useAppStore.getState>

export async function saveFixChecksActionDefault(
  target: SourceControlAiWriteTarget,
  actionId: SourceControlLaunchActionId,
  recipe: SourceControlActionRecipe,
  updateSettings: StoreState['updateSettingsOrThrow'],
  updateRepo: StoreState['updateRepo'],
  hostId?: ExecutionHostId
): Promise<void> {
  let expectedRepo: StoreState['repos'][number] | undefined
  if (target.type === 'repo') {
    const matches = useAppStore
      .getState()
      .repos.filter((candidate) =>
        hostId
          ? repoMatchesHostIdentity(candidate, target.repoId, hostId)
          : candidate.id === target.repoId
      )
    if (matches.length !== 1) {
      throw new Error('Could not save the Source Control AI action.')
    }
    expectedRepo = matches[0]
  }
  const updateTargetRepo: StoreState['updateRepo'] = (repoId, updates, options) =>
    hostId
      ? updateRepo(repoId, updates, { ...options, hostId, expectedRepo })
      : expectedRepo
        ? updateRepo(repoId, updates, { ...options, expectedRepo })
        : updateRepo(repoId, updates, options)
  await saveSourceControlAiActionRecipeForTarget({
    hostId,
    getStoreState: useAppStore.getState,
    updateSettings,
    updateRepo: updateTargetRepo,
    target,
    actionId,
    recipe
  })
}

export async function startFixChecksFromDialog(args: {
  signal?: AbortSignal
  onCreateAccepted?: () => void
  onFailureNotified?: () => void
  targetRepoId: string | null
  ownerHostId?: Parameters<typeof launchWorkItemDirect>[0]['ownerHostId']
  item: GitHubWorkItem
  agent: Parameters<typeof launchWorkItemDirect>[0]['agentOverride']
  commandInput: string
  /** Omitted when CLI arguments do not apply, so the launch resolves the global Agents setting. */
  agentArgs?: string
  actionAgentArgs?: string
  sessionOptions?: Readonly<Record<string, string>>
  chatSessionOptions?: Readonly<Record<string, string>>
  preferredSurface?: 'chat'
  launchChoice?: Parameters<typeof launchWorkItemDirect>[0]['launchChoice']
  agentLaunchPreferences?: Parameters<typeof launchWorkItemDirect>[0]['agentLaunchPreferences']
  sessionOptionsYieldToAgentArgs?: true
}): Promise<DirectWorkItemLaunchResult> {
  if (!args.targetRepoId) {
    return false
  }
  let failureNotified = false
  const onFailureNotified = () => {
    failureNotified = true
    args.onFailureNotified?.()
  }
  return await launchWorkItemDirect({
    signal: args.signal,
    onCreateAccepted: args.onCreateAccepted,
    onFailureNotified,
    item: { ...args.item, repoId: args.targetRepoId, pasteContent: args.commandInput },
    repoId: args.targetRepoId,
    ...(args.ownerHostId ? { ownerHostId: args.ownerHostId } : {}),
    launchSource: 'task_page',
    telemetrySource: 'sidebar',
    promptDelivery: 'submit-after-ready',
    agentOverride: args.agent,
    agentLaunchPreferences: args.agentLaunchPreferences,
    agentArgs: args.agentArgs,
    actionAgentArgs: args.actionAgentArgs,
    ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
    ...(args.chatSessionOptions !== undefined
      ? { chatSessionOptions: args.chatSessionOptions }
      : {}),
    ...(args.launchChoice || args.preferredSurface
      ? {
          launchChoice: {
            ...args.launchChoice,
            ...(args.preferredSurface ? { preferredSurface: args.preferredSurface } : {})
          }
        }
      : {}),
    sessionOptionsYieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
    openModalFallback: () => {
      if (failureNotified) {
        return
      }
      if (args.agent) {
        notifyAgentLaunchFailure(args.agent, agentLaunchRecoveryMessage('refreshProjects'))
      } else {
        toast.error(
          translate(
            'auto.components.PullRequestPage.c4c02ea23e',
            'Unable to create a fix workspace automatically.'
          )
        )
      }
      onFailureNotified()
    }
  })
}

export async function fixBrokenPullRequestChecks(args: {
  targetRepoId: string | null
  fixingChecks: boolean
  failedChecks: PRCheckDetail[]
  item: GitHubWorkItem
  repoPath: string | null
  prRepo: GitHubRepositoryIdentity | null
  sourceContext?: TaskSourceContext | null
  list: PRCheckDetail[]
  mountedRef: { current: boolean }
  setFixingChecks: (value: boolean) => void
  setFixChecksComposerPrompt: (value: string | null) => void
}): Promise<void> {
  if (!args.targetRepoId || args.fixingChecks) {
    return
  }
  if (args.failedChecks.length === 0) {
    toast.message(
      translate('auto.components.PullRequestPage.51c65c0265', 'No broken checks to fix.')
    )
    return
  }

  args.setFixingChecks(true)
  try {
    const basePrompt = await buildPullRequestFixChecksPrompt({
      item: args.item,
      checks: args.list,
      repoId: args.targetRepoId,
      repoPath: args.repoPath,
      prRepo: args.prRepo,
      sourceContext: args.sourceContext
    })
    const started = await startFixChecksAgent({
      item: args.item,
      repoId: args.targetRepoId,
      ...(args.sourceContext?.hostId ? { workspaceHostId: args.sourceContext.hostId } : {}),
      basePrompt,
      // Loading the logs takes a moment: an agent never takes the view from someone who left the page.
      isStillOnPage: () => args.mountedRef.current,
      launchSource: 'task_page',
      telemetrySource: 'sidebar',
      onSetupRequired: () => args.setFixChecksComposerPrompt(basePrompt),
      openModalFallback: () => {
        args.setFixChecksComposerPrompt(basePrompt)
      }
    })
    if (started) {
      toast.success(
        translate(
          'auto.components.PullRequestPage.85e62c5266',
          'Started an AI agent for the broken checks.'
        )
      )
    }
  } catch (err) {
    const message = errorMessage(err)
    console.error('Failed to start fix checks agent', err)
    toast.error(
      translate(
        'auto.components.PullRequestPage.98583589c6',
        'Failed to start an AI agent for the broken checks: {{value0}}',
        { value0: message }
      )
    )
  } finally {
    args.setFixingChecks(false)
  }
}
