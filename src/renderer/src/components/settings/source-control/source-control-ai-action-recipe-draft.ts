import type {
  SourceControlAiSettings,
  SourceControlAiModelChoice
} from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import { readActionModelSelection } from '#shared/source-control/ai/recipes/source-control-action-model-selection'
import type { SourceControlAiModelEdits } from '#shared/source-control/ai/settings/source-control-ai-action-model-edits'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  SOURCE_CONTROL_ACTION_IDS,
  SOURCE_CONTROL_LAUNCH_ACTION_IDS,
  SOURCE_CONTROL_TEXT_ACTION_IDS,
  type SourceControlActionLaunchPreferences,
  type SourceControlActionRecipe,
  type SourceControlActionId
} from '#shared/source-control/ai/recipes/source-control-ai-actions'

export type ActionRecipeDraftValue = {
  modelChoice?: SourceControlAiModelChoice
  /** Unsaved Model/Effort menu edits; their presence is what makes the model choice edited. */
  modelEdits?: SourceControlAiModelEdits
  commandInputTemplate: string
  agentArgs?: string
  argumentChoices?: SourceControlActionRecipe['argumentChoices']
  launchPreferences?: SourceControlActionLaunchPreferences
}

export type ActionRecipeDraftState = {
  values: Record<SourceControlActionId, ActionRecipeDraftValue>
  baseValues: Record<SourceControlActionId, ActionRecipeDraftValue>
}

export function textActionRecipeDraftPatch(
  draft: ActionRecipeDraftValue,
  base: ActionRecipeDraftValue
): Pick<SourceControlActionRecipe, 'commandInputTemplate' | 'agentArgs'> {
  const { commandInputTemplate } = draft
  return {
    ...(commandInputTemplate !== base.commandInputTemplate ? { commandInputTemplate } : {}),
    ...((draft.agentArgs ?? '') === (base.agentArgs ?? '') ? {} : { agentArgs: draft.agentArgs })
  }
}

export function followPersistedRecipeValues(
  current: ActionRecipeDraftState,
  persisted: ActionRecipeDraftState['values']
): ActionRecipeDraftState {
  const values = { ...persisted }
  for (const id of SOURCE_CONTROL_TEXT_ACTION_IDS) {
    const draft = current.values[id]
    const base = current.baseValues[id]
    if (draft === base) {
      continue
    }
    values[id] = {
      ...persisted[id],
      ...textActionRecipeDraftPatch(draft, base),
      ...(draft.modelEdits?.length
        ? { modelChoice: draft.modelChoice, modelEdits: draft.modelEdits }
        : {})
    }
  }
  // Launch choice offsets refer to the exact argument string in the same document.
  for (const id of SOURCE_CONTROL_LAUNCH_ACTION_IDS) {
    const draft = current.values[id]
    const base = current.baseValues[id]
    if (draft !== base && JSON.stringify(draft) !== JSON.stringify(base)) {
      values[id] = draft
    }
  }
  return { values, baseValues: persisted }
}

export function readActionRecipeInputValue(
  config: SourceControlAiSettings,
  actionId: SourceControlActionId
): ActionRecipeDraftValue {
  const recipe = config.actions?.[actionId]
  const choices: Partial<Record<string, SourceControlAiModelChoice>> =
    config.modelOverridesByOperation ?? {}
  const value = recipe?.commandInputTemplate
  // Execution trims templates; preserve trailing spaces while the user types the next word.
  return {
    commandInputTemplate:
      typeof value === 'string' ? value : DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES[actionId],
    agentArgs: recipe?.agentArgs,
    modelChoice: choices[actionId],
    argumentChoices: recipe?.argumentChoices,
    ...(recipe?.launchPreferences ? { launchPreferences: recipe.launchPreferences } : {})
  }
}

export function readActionRecipeInputValues(
  config: SourceControlAiSettings
): Record<SourceControlActionId, ActionRecipeDraftValue> {
  return Object.fromEntries(
    SOURCE_CONTROL_ACTION_IDS.map((actionId) => [
      actionId,
      readActionRecipeInputValue(config, actionId)
    ])
  ) as Record<SourceControlActionId, ActionRecipeDraftValue>
}

/** The model menu passes '' for arguments that were never saved. */
export function isSameActionRecipeDraft(
  left: ActionRecipeDraftValue,
  right: ActionRecipeDraftValue
): boolean {
  const serialize = (value: ActionRecipeDraftValue): string =>
    JSON.stringify({ ...value, agentArgs: value.agentArgs ?? '' })
  return serialize(left) === serialize(right)
}

export function serializeActionRecipeInputValues(
  values: Record<SourceControlActionId, ActionRecipeDraftValue>
): string {
  return JSON.stringify(SOURCE_CONTROL_ACTION_IDS.map((actionId) => [actionId, values[actionId]]))
}

/** A successful agent change can retire only the obsolete value it captured. */
export function retireActionLaunchPreferences(
  latest: SourceControlActionLaunchPreferences | undefined,
  captured: SourceControlActionLaunchPreferences | undefined,
  selected: SourceControlActionRecipe['agentId']
): SourceControlActionLaunchPreferences | undefined {
  if (!captured || latest !== captured) {
    return latest
  }
  const selection = readActionModelSelection(captured)
  const obsolete = [selection?.model, ...Object.values(selection?.options ?? {})].some(
    (entry) => entry && entry.agentId !== selected
  )
  return captured.agentId !== selected || obsolete ? undefined : latest
}
