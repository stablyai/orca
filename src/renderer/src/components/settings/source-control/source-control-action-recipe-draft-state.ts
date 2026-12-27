import {
  transportActionArgumentChoices,
  demoteActionArgumentChoices,
  type ActionArgumentChoices
} from '../../../../../shared/source-control/ai/recipes/source-control-action-argument-document'
import { liftActionPermissionArgs } from '../../../../../shared/source-control/ai/recipes/source-control-action-permission-lift'
import { useEffect, useMemo, useState, type SetStateAction } from 'react'
import type {
  SourceControlAiSettings,
  SourceControlAiModelChoice,
  SourceControlAiSettingsPatch
} from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import {
  setSourceControlActionDefault,
  SOURCE_CONTROL_TEXT_ACTION_IDS,
  type SourceControlActionLaunchPreferences,
  type SourceControlActionId
} from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiModelEdits } from '../../../../../shared/source-control/ai/settings/source-control-ai-action-model-edits'
import { replayGlobalTextModelEdits } from './text-actions/source-control-text-action-model-replay'
import {
  type ActionRecipeDraftState,
  readActionRecipeInputValues,
  serializeActionRecipeInputValues
} from './source-control-ai-action-recipe-draft'

type UseSourceControlActionRecipeDraftStateArgs = {
  config: SourceControlAiSettings
  customPromptDiscardSignal?: number
  onCustomPromptDirtyChange?: (dirty: boolean) => void
  writeConfig: (patch: SourceControlAiSettingsPatch) => Promise<void>
}

/** A model choice the user did not edit in the menu follows the saved one, so another editor's newer pick shows. */
function rebaseUneditedModelChoices(
  draft: ActionRecipeDraftState['values'],
  persisted: ActionRecipeDraftState['values']
): ActionRecipeDraftState['values'] {
  const values = { ...draft }
  for (const actionId of SOURCE_CONTROL_TEXT_ACTION_IDS) {
    const value = values[actionId]
    if (!value.modelEdits?.length) {
      values[actionId] = { ...value, modelChoice: persisted[actionId].modelChoice }
    }
  }
  return values
}

/**
 * Follow a newly saved recipe unless the user still has their own change. Both the draft and its
 * old base take unedited model choices from the new save, so another editor's model pick is never
 * mistaken for a local edit.
 */
function followPersistedRecipeValues(
  current: ActionRecipeDraftState,
  persisted: ActionRecipeDraftState['values']
): ActionRecipeDraftState {
  const values = rebaseUneditedModelChoices(current.values, persisted)
  const serialized = serializeActionRecipeInputValues(values)
  if (
    serialized ===
      serializeActionRecipeInputValues(rebaseUneditedModelChoices(current.baseValues, persisted)) ||
    serialized === serializeActionRecipeInputValues(persisted)
  ) {
    return { values: persisted, baseValues: persisted }
  }
  return { values, baseValues: persisted }
}

export function useSourceControlActionRecipeDraftState({
  config,
  customPromptDiscardSignal,
  onCustomPromptDirtyChange,
  writeConfig
}: UseSourceControlActionRecipeDraftStateArgs) {
  const persistedActionRecipeValues = useMemo(() => readActionRecipeInputValues(config), [config])
  const [storedDraftState, setActionRecipeDraftState] = useState<ActionRecipeDraftState>(() => ({
    values: persistedActionRecipeValues,
    baseValues: persistedActionRecipeValues
  }))
  // Adjusted during render so a newer save shows in the same frame the settings change.
  const [followedPersisted, setFollowedPersisted] = useState(persistedActionRecipeValues)
  let actionRecipeDraftState = storedDraftState
  if (followedPersisted !== persistedActionRecipeValues) {
    actionRecipeDraftState = followPersistedRecipeValues(
      storedDraftState,
      persistedActionRecipeValues
    )
    setFollowedPersisted(persistedActionRecipeValues)
    setActionRecipeDraftState((current) =>
      followPersistedRecipeValues(current, persistedActionRecipeValues)
    )
  }
  const [seenDiscardSignal, setSeenDiscardSignal] = useState(customPromptDiscardSignal)
  if (seenDiscardSignal !== customPromptDiscardSignal) {
    actionRecipeDraftState = {
      values: persistedActionRecipeValues,
      baseValues: persistedActionRecipeValues
    }
    setSeenDiscardSignal(customPromptDiscardSignal)
    setActionRecipeDraftState(actionRecipeDraftState)
  }
  const [savingActionTemplateIds, setSavingActionTemplateIds] = useState<
    Partial<Record<SourceControlActionId, boolean>>
  >({})
  const actionRecipeDraftSerialized = useMemo(
    () => serializeActionRecipeInputValues(actionRecipeDraftState.values),
    [actionRecipeDraftState.values]
  )
  const actionRecipeBaseSerialized = useMemo(
    () => serializeActionRecipeInputValues(actionRecipeDraftState.baseValues),
    [actionRecipeDraftState.baseValues]
  )
  const actionTemplateDirty = actionRecipeDraftSerialized !== actionRecipeBaseSerialized

  useEffect(() => {
    onCustomPromptDirtyChange?.(actionTemplateDirty)
  }, [actionTemplateDirty, onCustomPromptDirtyChange])

  useEffect(
    () => () => {
      onCustomPromptDirtyChange?.(false)
    },
    [onCustomPromptDirtyChange]
  )

  const onActionTemplateChange = (actionId: SourceControlActionId, value: string): void => {
    setActionRecipeDraftState((current) => ({
      ...current,
      values: {
        ...current.values,
        [actionId]: {
          ...current.values[actionId],
          commandInputTemplate: value
        }
      }
    }))
  }

  const onActionAgentArgsChange = (
    actionId: SourceControlActionId,
    value: string,
    commit = false
  ): void => {
    setActionRecipeDraftState((current) => {
      const { agentId: _binding, ...valueDraft } = commit
        ? liftActionPermissionArgs(
            {
              ...current.values[actionId],
              agentId: config.actions?.[actionId]?.agentId,
              argumentChoices: transportActionArgumentChoices(current.values[actionId], value),
              agentArgs: value
            },
            true,
            actionId
          )
        : {
            ...current.values[actionId],
            agentId: config.actions?.[actionId]?.agentId,
            argumentChoices: transportActionArgumentChoices(current.values[actionId], value),
            agentArgs: value
          }
      return { ...current, values: { ...current.values, [actionId]: valueDraft } }
    })
  }

  const onActionLaunchPreferencesChange = (
    actionId: SourceControlActionId,
    update: SetStateAction<SourceControlActionLaunchPreferences | undefined>,
    userArgs?: string,
    argumentChoices?: ActionArgumentChoices | null
  ): void => {
    setActionRecipeDraftState((current) => {
      const latest = current.values[actionId].launchPreferences
      const next = typeof update === 'function' ? update(latest) : update
      // A completion with no owned change must not materialize an explicit clear.
      if (typeof update === 'function' && next === latest) {
        return current
      }
      return {
        ...current,
        values: {
          ...current.values,
          [actionId]: {
            ...current.values[actionId],
            launchPreferences: next,
            ...(argumentChoices !== undefined
              ? { argumentChoices: argumentChoices ?? undefined }
              : {}),
            ...(userArgs !== undefined ? { agentArgs: userArgs } : {})
          }
        }
      }
    })
  }

  const onTextModelChoiceChange = (
    actionId: SourceControlActionId,
    modelChoice: SourceControlAiModelChoice | undefined,
    agentArgs: string,
    modelEdits: SourceControlAiModelEdits | undefined
  ): void => {
    setActionRecipeDraftState((current) => ({
      ...current,
      values: {
        ...current.values,
        [actionId]: { ...current.values[actionId], modelChoice, agentArgs, modelEdits }
      }
    }))
  }

  const retireActionAgentDocument = (actionId: SourceControlActionId, agentId: unknown): void => {
    setActionRecipeDraftState((current) => {
      const value = current.values[actionId]
      if (!value.argumentChoices || value.argumentChoices.syntaxAgent === agentId) {
        return current
      }
      return {
        ...current,
        values: { ...current.values, [actionId]: demoteActionArgumentChoices(value) }
      }
    })
  }

  const saveActionTemplateDraft = async (actionId: SourceControlActionId): Promise<void> => {
    const submitted = storedDraftState.values[actionId]
    const { agentId: _binding, ...nextValue } = liftActionPermissionArgs(
      { ...actionRecipeDraftState.values[actionId], agentId: config.actions?.[actionId]?.agentId },
      true,
      actionId
    )
    if (
      JSON.stringify(nextValue) === JSON.stringify(actionRecipeDraftState.baseValues[actionId]) ||
      savingActionTemplateIds[actionId]
    ) {
      return
    }
    const textAction = SOURCE_CONTROL_TEXT_ACTION_IDS.find((id) => id === actionId)
    const { modelEdits, ...recipeValue } = nextValue
    const replayEdits = textAction && modelEdits?.length ? modelEdits : undefined
    let savedValue = recipeValue
    setSavingActionTemplateIds((current) => ({ ...current, [actionId]: true }))
    try {
      await writeConfig((current) => {
        const choices: Partial<Record<string, SourceControlAiModelChoice>> =
          current.modelOverridesByOperation ?? {}
        // Menu edits replay against this write's settings and hosts; without them the saved model stays.
        const modelChoice =
          textAction && replayEdits
            ? replayGlobalTextModelEdits(current, textAction, replayEdits, nextValue.modelChoice)
            : choices[actionId]
        savedValue = { ...recipeValue, modelChoice }
        return {
          ...(textAction && replayEdits
            ? {
                modelOverridesByOperation: {
                  ...current.modelOverridesByOperation,
                  [textAction]: modelChoice
                }
              }
            : {}),
          actions: setSourceControlActionDefault(current.actions, actionId, {
            commandInputTemplate: nextValue.commandInputTemplate,
            agentArgs: nextValue.agentArgs,
            launchPreferences: nextValue.launchPreferences,
            argumentChoices: nextValue.argumentChoices
          })
        }
      })
      setActionRecipeDraftState((current) => ({
        values:
          JSON.stringify(current.values[actionId]) === JSON.stringify(submitted)
            ? { ...current.values, [actionId]: savedValue }
            : current.values,
        baseValues: { ...current.baseValues, [actionId]: savedValue }
      }))
    } finally {
      setSavingActionTemplateIds((current) => ({ ...current, [actionId]: false }))
    }
  }

  const discardActionTemplateDraft = (actionId: SourceControlActionId): void => {
    setActionRecipeDraftState((current) => ({
      ...current,
      values: {
        ...current.values,
        [actionId]: current.baseValues[actionId]
      }
    }))
  }

  const appendVariable = (actionId: SourceControlActionId, variable: string): void => {
    setActionRecipeDraftState((current) => {
      const currentTemplate = current.values[actionId].commandInputTemplate
      const separator = currentTemplate.endsWith('\n') || currentTemplate.length === 0 ? '' : ' '
      return {
        ...current,
        values: {
          ...current.values,
          [actionId]: {
            ...current.values[actionId],
            commandInputTemplate: `${currentTemplate}${separator}{${variable}}`
          }
        }
      }
    })
  }

  return {
    actionRecipeDraftState,
    savingActionTemplateIds,
    onActionTemplateChange,
    onActionAgentArgsChange,
    onActionLaunchPreferencesChange,
    retireActionAgentDocument,
    onTextModelChoiceChange,
    saveActionTemplateDraft,
    discardActionTemplateDraft,
    appendVariable
  }
}
