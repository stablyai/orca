import type { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'
import type { AgentChoicePatch, AgentDedicatedChoices } from '../choices/agent-launch-choices'
import {
  editSourceControlActionArguments,
  selectSourceControlActionRecipe,
  type CurrentActionSelection
} from '../../source-control/ai/recipes/source-control-action-selection'
import {
  selectedSourceControlActionPreferences,
  sourceControlActionExecutionArgs,
  demoteDisplacedActionArgumentChoices
} from '../../source-control/ai/recipes/source-control-action-launch-preferences'
import {
  editActionArgumentChoices,
  reconcileActionArgumentDocumentTransaction
} from '../../source-control/ai/recipes/source-control-action-argument-choices'
import { editActionArgumentChoicePreferences } from '../../source-control/ai/recipes/source-control-action-choice-preferences'
import { trimActionArgumentDocument } from '../../source-control/ai/recipes/source-control-action-argument-document'

type AcceptedChoices = ReturnType<typeof reconcileAgentChoiceArgsDetailed>
type EditedChoices = AgentDedicatedChoices & { options: Record<string, string> }

function editRecipeChoices(
  selection: CurrentActionSelection,
  entry: AgentPickerEntry,
  patch: AgentChoicePatch,
  accepted: AcceptedChoices,
  argumentsAuthored: boolean
): CurrentActionSelection {
  const selected = selectSourceControlActionRecipe(selection)
  const inheritsArgs = selection.source.scope === 'repo' && !selection.source.ownsArgs
  const choices = selectedSourceControlActionPreferences(selected, entry.agent) ?? {}
  const lowered = demoteDisplacedActionArgumentChoices(selected)
  const document = lowered === selected ? selection.current : trimActionArgumentDocument(lowered)
  const edited =
    inheritsArgs || selection.current.agentArgs === undefined || argumentsAuthored
      ? {
          ...selection.current,
          launchPreferences: editActionArgumentChoicePreferences(
            { ...selection.current, launchPreferences: selection.source.authoredPreferences },
            entry.agent,
            choices,
            patch,
            accepted.choices,
            inheritsArgs ? 'inherit' : 'default'
          )
        }
      : editActionArgumentChoices(
          { ...document, launchPreferences: selection.source.authoredPreferences },
          entry.agent,
          choices,
          patch,
          document.agentArgs ?? '',
          'default',
          accepted
        )
  return {
    current: {
      ...selection.current,
      ...(!inheritsArgs || argumentsAuthored
        ? {
            agentArgs:
              selection.current.agentArgs === undefined && !argumentsAuthored
                ? undefined
                : edited.agentArgs,
            argumentChoices: edited.argumentChoices
          }
        : {})
    },
    source: { ...selection.source, authoredPreferences: edited.launchPreferences }
  }
}

export function patchKeys(patch: AgentChoicePatch) {
  return [
    ...(patch.model !== undefined ? ['model'] : []),
    ...(patch.permissionMode !== undefined ? ['permissionMode'] : []),
    ...Object.keys(patch.options ?? {})
  ]
}

export function publishAccepted(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  result: AcceptedChoices,
  patch: AgentChoicePatch,
  argumentsAuthored: boolean,
  argumentsEffect?: string | null,
  rawSource = draft.pendingArguments ?? ''
): AgentPickerDraft {
  const authoredKeys = new Set(patchKeys(patch))
  const literalKeys = editLiteralKeys(draft, result, patch, authoredKeys, argumentsAuthored)
  const delegated = editDelegatedKeys(draft, result, patch, authoredKeys)
  let choices = editDraftChoices(draft.choices, patch)
  const { pendingArguments: _pending, ...accepted } = draft
  let selection = draft.recipeEdits?.selection
  if (selection) {
    selection = argumentsAuthored
      ? editRecipeArguments(selection, entry, patch, result, rawSource)
      : editRecipeChoices(selection, entry, patch, result, false)
    const recipe = selectSourceControlActionRecipe(selection)
    choices = choicesOfRecipe(
      selectedSourceControlActionPreferences(recipe, entry.agent),
      result,
      patch,
      authoredKeys,
      argumentsAuthored
    )
    argumentsEffect = sourceControlActionExecutionArgs(recipe, entry.agent)
  }
  const edits = draft.acceptedEdits
  const ownChoices = argumentsAuthored
    ? ownChoicesAfterArgumentsEdit(edits?.choices, result, patch)
    : ownChoicesAfterPanelEdit(edits?.choices, patch)
  return {
    ...accepted,
    acceptedEdits: {
      choices: ownChoices,
      ...(argumentsAuthored
        ? { arguments: rawSource || null }
        : edits?.arguments !== undefined
          ? { arguments: argumentsEffect === undefined ? edits.arguments : argumentsEffect }
          : {})
    },
    choices: {
      ...(choices.model ? { model: choices.model } : {}),
      ...(choices.permissionMode ? { permissionMode: choices.permissionMode } : {}),
      ...(Object.keys(choices.options).length ? { options: choices.options } : {})
    },
    delegated: [...delegated],
    literalKeys: [...literalKeys],
    ...(argumentsEffect !== undefined
      ? {
          arguments: argumentsEffect,
          ...(entry.ownerKey ? { argumentsOwner: entry.ownerKey } : {})
        }
      : {}),
    ...(selection
      ? {
          recipeEdits: {
            selection,
            changed: true,
            argumentsAuthored: argumentsAuthored || draft.recipeEdits!.argumentsAuthored
          }
        }
      : {})
  }
}

/** Choices the arguments text spells out. An edit removes its keys; typed arguments add what they contain. */
function editLiteralKeys(
  draft: AgentPickerDraft,
  result: AcceptedChoices,
  patch: AgentChoicePatch,
  authoredKeys: ReadonlySet<string>,
  argumentsAuthored: boolean
): Set<string> {
  const literalKeys = new Set(draft.literalKeys)
  for (const key of authoredKeys) {
    literalKeys.delete(key)
  }
  if (argumentsAuthored) {
    for (const occurrence of result.recognized) {
      if (patch.options?.[occurrence.key] !== null) {
        literalKeys.add(occurrence.key)
      }
    }
  }
  return literalKeys
}

/** Choices left to the agent: those set to null, and the options a cleared model took along. */
function editDelegatedKeys(
  draft: AgentPickerDraft,
  result: AcceptedChoices,
  patch: AgentChoicePatch,
  authoredKeys: ReadonlySet<string>
): Set<string> {
  const delegated = new Set(draft.delegated)
  for (const key of authoredKeys) {
    const value = key === 'model' ? patch.model : patch.options?.[key]
    if (value === null) {
      delegated.add(key)
    } else {
      delegated.delete(key)
    }
  }
  if (patch.model === null) {
    for (const key of Object.keys(draft.choices.options ?? {})) {
      if (result.choices.options?.[key] === undefined) {
        delegated.add(key)
      }
    }
  }
  return delegated
}

function editDraftChoices(current: AgentDedicatedChoices, patch: AgentChoicePatch): EditedChoices {
  const choices = { ...current, options: { ...current.options } }
  if (patch.model !== undefined) {
    choices.model = patch.model ?? undefined
  }
  if (patch.permissionMode !== undefined) {
    choices.permissionMode = patch.permissionMode === 'default' ? undefined : patch.permissionMode
  }
  for (const [key, value] of Object.entries(patch.options ?? {})) {
    if (value === null) {
      delete choices.options[key]
    } else {
      choices.options[key] = value
    }
  }
  return choices
}

function editRecipeArguments(
  selection: CurrentActionSelection,
  entry: AgentPickerEntry,
  patch: AgentChoicePatch,
  result: AcceptedChoices,
  rawSource: string
): CurrentActionSelection {
  const inheritsArgs = selection.source.scope === 'repo' && !selection.source.ownsArgs
  const raw = editSourceControlActionArguments(
    inheritsArgs
      ? { ...selection, current: { ...selection.current, argumentChoices: undefined } }
      : selection,
    rawSource
  )
  const document = reconcileActionArgumentDocumentTransaction(
    {
      ...raw.current,
      agentId: entry.agent,
      launchPreferences: raw.source.authoredPreferences
    },
    'arguments-edit',
    undefined,
    result
  ).recipe
  const withArguments = {
    current: {
      ...raw.current,
      agentArgs: document.agentArgs,
      argumentChoices: document.argumentChoices
    },
    source: {
      ...raw.source,
      ...(raw.source.scope === 'repo' ? { ownsArgs: true } : {}),
      authoredPreferences: document.launchPreferences
    }
  }
  const { model: _model, ...ownPatch } = patch
  ownPatch.options = Object.fromEntries(
    Object.entries(patch.options ?? {}).filter(([key]) => key !== 'effort')
  )
  return editRecipeChoices(withArguments, entry, ownPatch, result, true)
}

/** The recipe's preferences with the recognized arguments on top, except a panel edit's own keys and cleared options. */
function choicesOfRecipe(
  preferences: AgentDedicatedChoices | undefined,
  result: AcceptedChoices,
  patch: AgentChoicePatch,
  authoredKeys: ReadonlySet<string>,
  argumentsAuthored: boolean
): EditedChoices {
  const choices = { ...preferences, options: { ...preferences?.options } }
  for (const occurrence of result.recognized) {
    if (authoredKeys.has(occurrence.key) && !argumentsAuthored) {
      continue
    }
    if (occurrence.key === 'model') {
      choices.model = occurrence.value
    } else if (occurrence.key === 'permissionMode') {
      choices.permissionMode = result.sourceChoices.permissionMode
    } else if (patch.options?.[occurrence.key] !== null) {
      choices.options[occurrence.key] = occurrence.value
    }
  }
  return choices
}

/** Recognized choices now live in the arguments text, so they leave the own edits; cleared options are kept as null. */
function ownChoicesAfterArgumentsEdit(
  edited: AgentChoicePatch | undefined,
  result: AcceptedChoices,
  patch: AgentChoicePatch
): AgentChoicePatch {
  const options = { ...edited?.options }
  const own: AgentChoicePatch = { ...edited, options }
  for (const occurrence of result.recognized) {
    if (occurrence.key === 'model') {
      delete own.model
    } else if (occurrence.key === 'permissionMode') {
      delete own.permissionMode
    } else {
      delete options[occurrence.key]
    }
  }
  for (const [key, value] of Object.entries(patch.options ?? {})) {
    if (value === null) {
      options[key] = null
    }
  }
  return own
}

function ownChoicesAfterPanelEdit(
  edited: AgentChoicePatch | undefined,
  patch: AgentChoicePatch
): AgentChoicePatch {
  const own: AgentChoicePatch = { ...edited, options: { ...edited?.options } }
  if (patch.model !== undefined) {
    own.model = patch.model
  }
  if (patch.permissionMode !== undefined) {
    own.permissionMode = patch.permissionMode
  }
  Object.assign(own.options!, patch.options)
  return own
}
