import { useSourceControlState } from '../panel/worktree-scope'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { applySourceControlPickerDraft } from '../../../../lib/source-control/ai/source-control-agent-launch-picker'
import {
  canonicalSourceControlActionSelection,
  commitSourceControlActionArguments,
  editSourceControlActionArguments,
  pickSourceControlActionAgent,
  selectSourceControlActionRecipe,
  type CurrentActionSelection
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import { captureSourceControlActionSelection } from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { resolveSourceControlLaunchAgentScope } from '../../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { renderSourceControlActionCommandTemplate } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { savedSurfaceForPick } from '@/lib/source-control/ai/source-control-agent-picker'
import type { SourceControlAgentActionDialogProps } from './SourceControlAgentActionDialog'
import type { UseSourceControlAgentActionDialogResult } from './source-control-agent-action-dialog-result'
import {
  buildSourceControlAgentSaveTargets,
  buildSourceControlAgentScopeNote,
  buildSourceControlAgentStatusCopy
} from './source-control-agent-action-dialog-support'
import { useSourceControlAgentActionStart } from './useSourceControlAgentActionStart'
import { useSourceControlActionAgentChoice } from './use-source-control-action-agent-choice'
import { useTranslate } from '@/i18n/use-translate'

const DEFAULT_SAVE_TARGET_VALUE = 'global'

export function useSourceControlAgentActionDialog({
  open,
  initialRecipe: capturedRecipe,
  initialSelection,
  onOpenChange,
  actionId,
  baseCommandInput,
  worktreeId,
  groupId,
  placementWorkspaceId,
  initialCwd,
  connectionId,
  repoId,
  promptDelivery = 'submit-after-ready',
  launchPlatform,
  launchSource,
  recoveryContext,
  onSaveAgentDefault,
  onLaunchAccepted,
  onLaunchAborted,
  onLaunched,
  onStart
}: SourceControlAgentActionDialogProps): UseSourceControlAgentActionDialogResult {
  const t = useTranslate()
  const settings = useSourceControlState((state) => state.settings)
  const repo = useSourceControlState((state) =>
    selectRepoByIdForActiveWorkspace(state, repoId ?? null)
  )
  const [initialActionSelection] = useState<CurrentActionSelection>(
    () =>
      initialSelection ??
      (capturedRecipe
        ? canonicalSourceControlActionSelection(capturedRecipe)
        : captureSourceControlActionSelection({ settings, repo, actionId }))
  )
  const [currentSelection, setCurrentSelection] =
    useState<CurrentActionSelection>(initialActionSelection)
  const recipe = useMemo(
    () => selectSourceControlActionRecipe(currentSelection),
    [currentSelection]
  )
  const initialRecipe = useMemo(
    () => selectSourceControlActionRecipe(initialActionSelection),
    [initialActionSelection]
  )
  const [argumentsEdited, setArgumentsEdited] = useState(false)
  const [livePick, setLivePick] = useState<AgentLaunchSurface | undefined>(undefined)
  const commandTemplate = recipe.commandInputTemplate ?? '{basePrompt}'
  const agentArgs = recipe.agentArgs ?? ''
  const initialCommandTemplate = initialRecipe.commandInputTemplate ?? '{basePrompt}'
  const saveTargets = useMemo(() => buildSourceControlAgentSaveTargets(repoId), [repoId])
  const [saveLaunchRecipe, setSaveLaunchRecipe] = useState(true)
  const [explicitSaveTarget, setSaveTargetValue] = useState<string>()
  const connectionUnavailable = Boolean(worktreeId && connectionId === undefined)

  const closeDialog = useCallback(() => onOpenChange(false), [onOpenChange])

  const choice = useSourceControlActionAgentChoice({
    open,
    worktreeId,
    repoId,
    repo,
    recipe,
    livePick,
    terminalOnly: Boolean(placementWorkspaceId)
  })
  const launchAgentScope = useMemo(
    () =>
      resolveSourceControlLaunchAgentScope({
        settings: { ...settings, ...choice.observation.preferences },
        repo,
        actionId
      }),
    [actionId, repo, settings, choice.observation.preferences]
  )
  // Update existing repo overrides in place; a new global default would remain shadowed.
  const defaultSaveTargetValue =
    launchAgentScope.overridesGlobalAgent && repoId ? 'repo' : DEFAULT_SAVE_TARGET_VALUE
  const saveTargetValue = explicitSaveTarget ?? defaultSaveTargetValue
  const { selectedAgent, detectedAgents, detecting, selection } = choice
  const [initialSelectedAgent, setInitialSelectedAgent] = useState<TuiAgent | null>(null)
  useEffect(() => {
    if (initialSelectedAgent === null && selectedAgent !== null) {
      setInitialSelectedAgent(selectedAgent)
    }
  }, [initialSelectedAgent, selectedAgent])
  const currentAgent = recipe.agentId ?? selectedAgent
  const initialAgent = initialRecipe.agentId ?? initialSelectedAgent
  const hasUnsavedDraft =
    (initialAgent !== null && initialAgent !== undefined && currentAgent !== initialAgent) ||
    commandTemplate.trim() !== initialCommandTemplate.trim() ||
    agentArgs.trim() !== (initialRecipe.agentArgs ?? '').trim()
  const commandInput = renderSourceControlActionCommandTemplate(commandTemplate, {
    basePrompt: baseCommandInput
  })
  const trimmedCommandInput = commandInput.trim()
  const {
    deliveryPlan,
    resetDeliveryPlan,
    cancelStart,
    isStarting,
    isCreateAccepted,
    handleStart
  } = useSourceControlAgentActionStart({
    open,
    connectionId,
    selectedAgent,
    commandInput,
    trimmedCommandInput,
    agentArgsApply: choice.launchAppliesAgentArgs,
    recipe: choice.canSaveSurface ? recipe : (({ surface: _surface, ...rest }) => rest)(recipe),
    prepareRecipe: (agent) => {
      const submitted = argumentsEdited
        ? commitSourceControlActionArguments(currentSelection, agent).recipe
        : recipe
      return choice.canSaveSurface
        ? submitted
        : (({ surface: _surface, ...rest }) => rest)(submitted)
    },
    saveLaunchRecipe,
    saveTargetValue,
    actionId,
    repoId,
    agentLaunchPreferences: choice.observation.preferences,
    repo,
    worktreeId,
    groupId,
    placementWorkspaceId,
    initialCwd,
    promptDelivery,
    launchPlatform,
    launchSource,
    recoveryContext,
    connectionUnavailable,
    detectedAgents,
    launchChoice: selection.choice,
    onStart,
    onSaveAgentDefault,
    onLaunchAccepted,
    onLaunchAborted,
    onLaunched,
    onClose: closeDialog
  })

  const canStart =
    Boolean(trimmedCommandInput) &&
    Boolean(selectedAgent) &&
    !choice.selectedAgentUnavailable &&
    !connectionUnavailable &&
    !detecting &&
    selection.ready &&
    !isStarting

  const statusCopy = buildSourceControlAgentStatusCopy(
    {
      selectedAgent,
      selectedAgentUnavailable: choice.selectedAgentUnavailable,
      connectionUnavailable,
      hasEnabledAgents: choice.hasEnabledAgents,
      detecting
    },
    t
  )

  // Why: editing any launch field invalidates the previewed delivery plan.
  const resetPlanAfter = useCallback(
    <T>(apply: (value: T) => void) =>
      (value: T): void => {
        apply(value)
        resetDeliveryPlan()
      },
    [resetDeliveryPlan]
  )
  // A pick changes route even for the same agent, so it always invalidates the previewed plan.
  const onAgentPick = (
    agent: TuiAgent,
    surface?: AgentLaunchSurface,
    draft?: AgentPickerDraft,
    entry?: AgentPickerEntry
  ): void => {
    const saved =
      selectedAgent === agent &&
      (surface === undefined || surface === currentSelection.current.surface)
        ? currentSelection.current.surface
        : savedSurfaceForPick(choice.observation.model, agent, surface, entry)
    setLivePick((current) => (selectedAgent === agent && surface === undefined ? current : surface))
    setCurrentSelection((previous) => {
      const picked = pickSourceControlActionAgent(
        argumentsEdited && selectedAgent !== agent
          ? commitSourceControlActionArguments(previous, selectedAgent ?? agent).selection
          : previous,
        agent,
        selectedAgent,
        saved
      )
      return draft && entry ? applySourceControlPickerDraft(picked, entry, draft) : picked
    })
    // A surface button always carries a draft. Only an argument edit in that draft,
    // or a different agent, replaces the dialog's pending arguments.
    if (draft?.recipeEdits?.changed || selectedAgent !== agent) {
      setArgumentsEdited(false)
    }
    resetDeliveryPlan()
  }
  const onAgentArgsChange = resetPlanAfter((agentArgs: string) => {
    setArgumentsEdited(true)
    setCurrentSelection((current) => editSourceControlActionArguments(current, agentArgs))
  })
  const onCommandTemplateChange = resetPlanAfter((commandInputTemplate: string) =>
    setCurrentSelection((selection) => ({
      ...selection,
      current: { ...selection.current, commandInputTemplate }
    }))
  )
  const onSaveLaunchRecipeChange = useMemo(
    () => resetPlanAfter(setSaveLaunchRecipe),
    [resetPlanAfter]
  )

  const agentScopeNote = useMemo(
    () => buildSourceControlAgentScopeNote(launchAgentScope),
    [launchAgentScope]
  )

  return {
    handleOpenChange: (nextOpen) => {
      if (!nextOpen) {
        cancelStart()
      }
      onOpenChange(nextOpen)
    },
    hasUnsavedDraft,
    agentScopeNote,
    agentOptions: choice.agentOptions,
    selectedAgent,
    hasEnabledAgents: choice.hasEnabledAgents,
    detecting,
    surfaceRows: {
      launchSelection: currentSelection,
      worktreeId: worktreeId ?? undefined,
      model: choice.observation.model,
      selection: choice.pickerSelection,
      contextKey: choice.observation.contextKey,
      surface: choice.liveSurface,
      onPick: onAgentPick
    },
    statusCopy,
    agentArgs,
    agentArgsApply: choice.launchAppliesAgentArgs,
    commandTemplate,
    recipe,
    saveLaunchRecipe,
    saveTargetValue,
    saveTargets,
    settings,
    repo,
    deliveryPlan,
    canStart,
    isStarting,
    isCreateAccepted,
    onAgentPick,
    onAgentArgsChange,
    onCommandTemplateChange,
    onSaveLaunchRecipeChange,
    onSaveAgentDefaultChange: setSaveTargetValue,
    handleStart
  }
}
