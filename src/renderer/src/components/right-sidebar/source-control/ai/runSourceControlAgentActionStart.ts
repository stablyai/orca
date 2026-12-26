import { useAppStore } from '@/store'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { projectSelectedSourceControlActionLaunch } from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import {
  sourceControlActionRecipeEntry,
  type SelectedSourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import {
  normalizeSourceControlActionRecipe,
  type SourceControlActionRecipe,
  type SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import {
  saveSourceControlActionRecipe,
  type SourceControlAiWriteTarget
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  canLaunchSourceControlSectionAgentInPlace,
  showSourceControlAgentStartedIn
} from './section-agent-placement'
import { sourceControlActionRecipeSaveMatchesTarget } from './source-control-action-recipe-match'
import { resolveSourceControlAgentSaveTarget } from './source-control-agent-action-dialog-support'
import { launchInNewTab, launchThroughCaller } from './source-control-agent-action-launch'
import type { RunSourceControlAgentActionStartArgs } from './source-control-agent-action-start-args'
import { admitSourceControlRecovery } from './source-control-recovery-admission'

export async function runSourceControlAgentActionStart(
  args: RunSourceControlAgentActionStartArgs
): Promise<boolean> {
  const { actionId, placementWorkspaceId, recoveryContext, signal, worktreeId } = args
  const recipe = structuredClone(args.recipe)
  // Detection and delivery planning can outlive the state that opened the composer.
  if (signal?.aborted) {
    return false
  }
  if (recoveryContext && !(await admitSourceControlRecovery(recoveryContext, signal))) {
    return false
  }
  if (signal?.aborted) {
    return false
  }

  const store = useAppStore.getState()
  const { settings } = store
  const repo = findCurrentRepo(store.repos, args.repo)
  const saveTarget = resolveSourceControlAgentSaveTarget(args.saveTargetValue, args.repoId)
  // Complete only the submitted selection; later parent changes cannot rewrite this launch.
  const recipeToSave = saveTarget
    ? completeRecipeForTarget(recipe, {
        target: saveTarget,
        settings: settings ?? {},
        repo,
        actionId
      })
    : recipe
  const launchRecipe = saveTarget ? sourceControlActionRecipeEntry(recipeToSave) : recipe
  const inPlaceWorkspaceId =
    placementWorkspaceId &&
    worktreeId &&
    canLaunchSourceControlSectionAgentInPlace(store, worktreeId, placementWorkspaceId)
      ? placementWorkspaceId
      : undefined
  const projection = projectSelectedSourceControlActionLaunch(
    launchRecipe,
    args.selectedAgent,
    { renderedPrompt: args.trimmedCommandInput, settings },
    placementWorkspaceId
      ? { ...args.launchChoice, requestedSurface: 'terminal' }
      : args.launchChoice
  )

  if (saveTarget && args.onSaveAgentDefault) {
    const alreadySaved = sourceControlActionRecipeSaveMatchesTarget({
      actionId,
      target: saveTarget,
      recipe: launchRecipe,
      settings,
      repo
    })
    if (!alreadySaved) {
      // Saving the selected recipe and delivering its prompt are independent user actions.
      void saveAgentDefault(args.onSaveAgentDefault, saveTarget, actionId, recipeToSave)
    }
  }

  const outcome = args.onStart
    ? await launchThroughCaller(args, args.onStart, projection)
    : worktreeId
      ? await launchInNewTab(args, projection, {
          worktreeId,
          inPlaceWorkspaceId,
          activeGroupIds: store.activeGroupIdByWorktree
        })
      : { launched: false, failureNotified: false }
  if (outcome === 'stopped') {
    return false
  }
  if (!outcome.launched) {
    if (!outcome.failureNotified) {
      toast.error(
        translate(
          'auto.components.right.sidebar.SourceControlAgentActionDialog.8e856842d1',
          'Could not start the selected agent.'
        )
      )
    }
    return false
  }

  const backgroundWorkspaceId =
    placementWorkspaceId && !inPlaceWorkspaceId && worktreeId ? worktreeId : undefined
  if (backgroundWorkspaceId) {
    showSourceControlAgentStartedIn(backgroundWorkspaceId, projection.selectedExecutionHostId)
  }
  args.onLaunched?.(backgroundWorkspaceId)
  if (!signal?.aborted) {
    args.onClose()
  }
  return true
}

function findCurrentRepo(
  repos: readonly Repo[],
  submittedRepo: RunSourceControlAgentActionStartArgs['repo']
): Repo | null {
  if (!submittedRepo) {
    return null
  }
  const hostId = getRepoExecutionHostId(submittedRepo)
  return repos.find((repo) => repoMatchesHostIdentity(repo, submittedRepo.id, hostId)) ?? null
}

/** The recipe as its save target would store it, filled in with what the target already holds. */
function completeRecipeForTarget(
  recipe: SelectedSourceControlActionRecipe,
  save: Omit<Parameters<typeof saveSourceControlActionRecipe>[0], 'recipe'>
): SourceControlActionRecipe {
  const saved = saveSourceControlActionRecipe({ ...save, recipe })
  const stored =
    'sourceControlAi' in saved
      ? saved.sourceControlAi.actions?.[save.actionId]
      : saved.update.sourceControlAi?.actionOverrides?.[save.actionId]
  return normalizeSourceControlActionRecipe(stored) ?? recipe
}

async function saveAgentDefault(
  onSaveAgentDefault: NonNullable<RunSourceControlAgentActionStartArgs['onSaveAgentDefault']>,
  target: SourceControlAiWriteTarget,
  actionId: SourceControlLaunchActionId,
  recipe: SourceControlActionRecipe
): Promise<void> {
  try {
    await onSaveAgentDefault(target, actionId, recipe)
  } catch (error) {
    console.error('onSaveAgentDefault failed', error)
    toast.error(
      translate(
        'sourceControl.actionSaveFailed',
        'Could not save this action. Try saving it again in Settings.'
      )
    )
  }
}
