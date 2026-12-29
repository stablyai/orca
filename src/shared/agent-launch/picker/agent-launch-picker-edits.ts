import { analyzeAgentChoiceArgs } from '../choices/agent-choice-args'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import { projectAgentLaunchProfile } from '../choices/agent-launch-profile'
import { agentPickerPanelArguments } from './agent-launch-picker-arguments'
import { TEXT_ACTION_DEFAULT_MODEL } from './agent-launch-picker-text-action'
import { agentPickerArgumentsText } from './agent-launch-picker-authority'
import { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'
import type { AgentChoicePatch } from '../choices/agent-launch-choices'
import {
  agentPickerEntryOptions,
  agentPickerModels,
  withComposedParts
} from './agent-launch-picker-catalog'
import {
  AGENT_DEFAULT_EFFORT,
  isUltracodeEffort,
  offeredEffort
} from '../../native-chat/input/session-options/native-chat-effort-levels'
import { optionCatalogAgent } from '../../agent-session/options/option-catalog-agent'
import type { AgentPermissionChoice } from '../permissions/tui-agent-permission-choice'
import { patchKeys, publishAccepted } from './agent-launch-picker-receipt'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from './agent-launch-picker-permission'
import { editAgentPickerSpeed, removeAgentPickerSpeed } from './agent-launch-picker-speed'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'

export type AgentPickerEdit =
  | { kind: 'choice'; patch: AgentChoicePatch }
  | { kind: 'permission'; value: AgentPermissionChoice }
  | { kind: 'speed'; key: string; value: string; model?: string }
  | { kind: 'arguments'; text: string; model?: string }
  | { kind: 'accept-arguments' }
  | { kind: 'remove-chip'; key: string; model?: string }

/** Accept the latest complete buffer once; earlier keystrokes have no semantic receipt. */
export function acceptAgentPickerArguments(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft
): AgentPickerDraft {
  if (
    draft.pendingArguments === undefined ||
    agentPickerArgumentsText(entry, draft) === undefined
  ) {
    return draft
  }
  const catalog = getAgentSessionOptionLaunchCatalog(entry.agent)
  const keys = new Set([
    'model',
    'permissionMode',
    ...(catalog?.unknownModelOptions ?? []).map((option) => option.id),
    ...(catalog?.models.flatMap((model) => model.options.map((option) => option.id)) ?? [])
  ])
  const pending = analyzeAgentChoiceArgs(entry.agent, draft.pendingArguments)
  const source = agentPickerArgumentsText(entry, draft) ?? ''
  const current = analyzeAgentChoiceArgs(entry.agent, source)
  const permission = agentPickerArgumentPermission(entry, draft)
  const pendingPermission = agentPickerArgumentPermission(entry, {
    ...draft,
    arguments: draft.pendingArguments
  })
  const selection = draft.recipeEdits?.selection
  const ownsSource = !selection || selection.source.scope === 'global' || selection.source.ownsArgs
  const pendingModel = pending.occurrences.find((item) => item.key === 'model' && item.source)
  const currentModel =
    current.occurrences.find((item) => item.key === 'model' && item.source)?.value ??
    agentPickerEffectiveChoices(entry, draft).model
  const ranges = current.occurrences.filter(
    (item) =>
      ownsSource &&
      item.key !== 'permissionMode' &&
      item.source &&
      !pending.opaqueKeys.has(item.key) &&
      (!pendingModel ||
        pendingModel.value === currentModel ||
        item.key === 'model' ||
        catalog?.unknownModelOptions?.some(
          (option) => option.id === item.key && option.apply.launchArgs
        )) &&
      (draft.literalKeys?.includes(item.key) ||
        (item.key === 'model'
          ? draft.choices.model === undefined
          : draft.choices.options?.[item.key] === undefined)) &&
      !pending.occurrences.some((incoming) => incoming.key === item.key)
  )
  const prefix = [
    ...(ownsSource &&
    permission &&
    !permission.opaque &&
    !pendingPermission &&
    (!draft.choices.permissionMode || draft.literalKeys?.includes('permissionMode'))
      ? [permission.flag]
      : []),
    ...(current.cut(ranges) !== null
      ? ranges
          .filter((item) => item.replacement === undefined)
          .map((item) => source.slice(item.start, item.end))
      : [])
  ]
    .filter(Boolean)
    .join(' ')
  let original = [prefix, draft.pendingArguments].filter(Boolean).join(' ')
  const retainedKeys = new Set(ranges.map((item) => item.key))
  if (ownsSource && permission && !permission.opaque && !pendingPermission) {
    retainedKeys.add('permissionMode')
  }
  const retainedOptions = Object.fromEntries(
    ranges.filter((item) => item.replacement !== undefined).map((item) => [item.key, item.value])
  )
  if (Object.keys(retainedOptions).length) {
    original = projectAgentLaunchProfile(entry.agent, undefined, {
      target: 'terminal',
      userArgs: original,
      choices: { permissionMode: 'own', options: retainedOptions }
    }).args
  }
  const result = reconcileAgentChoiceArgsDetailed({
    agent: entry.agent,
    userArgs: original,
    choices: agentPickerEffectiveChoices(entry, draft),
    mode: 'arguments-edit',
    keys,
    retainedKeys
  })
  return publishAccepted(
    entry,
    draft,
    result,
    result.effects,
    true,
    result.userArgs || null,
    original
  )
}

// The speed edit composes its model id from these, so it sees the parts the patch records.
function composedChoices(draft: AgentPickerDraft, patch: AgentChoicePatch): Record<string, string> {
  const options = { ...draft.choices.options }
  for (const [id, value] of Object.entries(patch.options ?? {})) {
    if (value !== null) {
      options[id] = value
    }
  }
  return options
}

/** A model pick also drops each carried option its listed row does not offer, which no control would
 *  show. Ultracode the model lacks leaves the level picked with it. */
function withoutUnofferedOptions(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  patch: AgentChoicePatch
): AgentChoicePatch {
  const carried = draft.choices.options
  // Moving between two named models clears the options anyway.
  const moves = draft.choices.model !== undefined && draft.choices.model !== patch.model
  const row =
    patch.model && carried && !moves && entry.catalog.origin !== 'unknown'
      ? agentPickerModels(entry, draft.surface).find(({ id }) => id === patch.model)
      : undefined
  if (!row || !carried) {
    return patch
  }
  const offered = agentPickerEntryOptions(entry, row.id, draft.surface)
  const offers = (id: string, value: string): boolean => {
    // A terminal draft holds its Ultracode unseen, for when it opens as a chat.
    const options =
      id === 'effort' && isUltracodeEffort(value) && entry.surfaces.includes('chat')
        ? agentPickerEntryOptions(entry, row.id, 'chat')
        : offered
    const kind = options.find((option) => option.id === id)?.kind
    return kind?.type === 'select'
      ? kind.choices.some((choice) => choice.value === value)
      : kind !== undefined
  }
  const dropped: Record<string, string | null> = {}
  for (const id of ['effort', 'fastMode', 'serviceTier']) {
    const value = carried[id]
    if (
      value === undefined ||
      patch.options?.[id] !== undefined ||
      // The person's own Arguments are theirs to change.
      draft.literalKeys?.includes(id) ||
      (id === 'effort' && row.effortsKnown === false)
    ) {
      continue
    }
    const kept =
      id === 'effort'
        ? offeredEffort(value, (effort) => offers(id, effort))
        : offers(id, value)
          ? value
          : undefined
    if (kept !== value) {
      dropped[id] = kept ?? null
    }
  }
  return Object.keys(dropped).length
    ? { ...patch, options: { ...dropped, ...patch.options } }
    : patch
}

/** Whether `effort` leaves the level to the agent. Claude's own level is named only over a Settings
 *  effort, which would fill the omission. */
function delegatesEffort(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  effort: string | null | undefined
): boolean {
  if (effort !== AGENT_DEFAULT_EFFORT || optionCatalogAgent(entry.agent) !== 'claude') {
    return effort === TEXT_ACTION_DEFAULT_MODEL
  }
  const { effort: _own, ...options } = draft.choices.options ?? {}
  const omitted = agentPickerEffectiveChoices(entry, {
    ...draft,
    choices: { ...draft.choices, options },
    delegated: draft.delegated?.filter((key) => key !== 'effort')
  })
  return omitted.options?.effort === undefined
}

/** One accepted breakdown feeds the full launch draft and the captured own-source writer. */
export function applyAgentPickerEdit(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  edit: AgentPickerEdit
): AgentPickerDraft {
  if (entry.textGeneration && edit.kind === 'choice') {
    const choices = { ...draft.choices, options: { ...draft.choices.options } }
    const changed = new Set(draft.textChanges)
    if (edit.patch.model !== undefined) {
      changed.add('model')
      if (edit.patch.model === TEXT_ACTION_DEFAULT_MODEL) {
        delete choices.model
      } else if (edit.patch.model) {
        choices.model = edit.patch.model
      }
      const model = choices.model ?? entry.terminal.model
      const effort = entry.textGeneration.effortByModel[model ?? '']
      choices.options = effort ? { effort } : {}
      changed.delete('effort')
    }
    if (edit.patch.options?.effort !== undefined) {
      changed.add('effort')
      if (edit.patch.options.effort === TEXT_ACTION_DEFAULT_MODEL) {
        delete choices.options.effort
      } else if (edit.patch.options.effort) {
        choices.options.effort = edit.patch.options.effort
      }
    }
    return { ...draft, choices, textChanges: [...changed] }
  }
  if (edit.kind === 'arguments') {
    return agentPickerArgumentsText(entry, draft) === undefined
      ? draft
      : {
          ...draft,
          pendingArguments: edit.text,
          ...(entry.ownerKey ? { argumentsOwner: entry.ownerKey } : {})
        }
  }
  draft = acceptAgentPickerArguments(entry, draft)
  if (edit.kind === 'accept-arguments') {
    return draft
  }
  const picked: AgentChoicePatch =
    edit.kind === 'choice'
      ? delegatesEffort(entry, draft, edit.patch.options?.effort)
        ? // The Default level delegates effort, so the launch sends none and the agent picks.
          { ...edit.patch, options: { ...edit.patch.options, effort: null } }
        : edit.patch
      : edit.kind === 'permission'
        ? { permissionMode: edit.value }
        : edit.kind === 'speed'
          ? { options: { [edit.key]: edit.value } }
          : edit.key === 'model'
            ? { model: null }
            : edit.key === 'permissionMode'
              ? { permissionMode: 'own' }
              : {
                  options: {
                    [edit.key]:
                      edit.key === 'fastMode'
                        ? 'false'
                        : edit.key === 'serviceTier'
                          ? 'default'
                          : null
                  }
                }
  const source = agentPickerArgumentsText(entry, draft) ?? ''
  const visible = agentPickerPanelArguments(entry, draft)
  draft = { ...draft, literalKeys: visible.context.literalKeys }
  const catalog = getAgentSessionOptionLaunchCatalog(entry.agent)
  const modelOptions = visible.choices.model
    ? (findCatalogModel(catalog ?? { models: [], modelApply: {} }, visible.choices.model)
        ?.options ??
      catalog?.unknownModelOptions ??
      [])
    : []
  const patch = withComposedParts(
    agentPickerModels(entry, draft.surface).find((row) => row.id === visible.choices.model),
    visible.choices,
    modelOptions,
    withoutUnofferedOptions(entry, draft, picked)
  )
  const keys = new Set(patchKeys(patch))
  const dependency = modelOptions.some(
    (option) => keys.has(option.id) && option.apply.composedIntoModel
  )
  const result = reconcileAgentChoiceArgsDetailed({
    agent: entry.agent,
    userArgs: source,
    choices: visible.choices,
    mode: 'choice-edit',
    keys: dependency ? new Set([...keys, 'model']) : keys,
    patch,
    sourceEdit: true,
    ...(patch.permissionMode !== undefined
      ? { permissionRanges: agentPickerArgumentPermission(entry, draft)?.ranges }
      : {})
  })
  const analysis = analyzeAgentChoiceArgs(entry.agent, source)
  if ([...keys].some((key) => analysis.opaqueKeys.has(key))) {
    return draft
  }
  const domain =
    patch.permissionMode && patch.permissionMode !== 'default'
      ? editAgentPickerPermission(entry, draft, patch.permissionMode)
      : edit.kind === 'speed' ||
          (edit.kind === 'remove-chip' && (edit.key === 'fastMode' || edit.key === 'serviceTier'))
        ? (edit.kind === 'remove-chip' ? removeAgentPickerSpeed : editAgentPickerSpeed)(
            entry,
            { ...draft, choices: { ...draft.choices, options: composedChoices(draft, patch) } },
            edit.key,
            patch.options![edit.key]!,
            visible.choices.model ?? edit.model
          )
        : undefined
  return publishAccepted(
    entry,
    draft,
    result,
    result.effects,
    false,
    domain ? domain.arguments : draft.arguments !== undefined ? result.userArgs || null : undefined
  )
}
