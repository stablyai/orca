import {
  codexChatSpeed,
  switchModelTier
} from '../../native-chat/input/session-options/codex-chat-speed'
import { analyzeAgentChoiceArgs } from '../choices/agent-choice-args'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
import { projectAgentLaunchProfile } from '../choices/agent-launch-profile'
import { agentPickerPanelArguments } from './agent-launch-picker-arguments'
import { TEXT_ACTION_DEFAULT_MODEL } from './agent-launch-picker-text-action'
import { agentPickerArgumentsText } from './agent-launch-picker-authority'
import { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'
import type { AgentChoicePatch } from '../choices/agent-launch-choices'
import { agentPickerModels, withComposedParts } from './agent-launch-picker-catalog'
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

function withCodexChatSpeed(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  picked: AgentChoicePatch
): AgentChoicePatch {
  if (entry.agent !== 'codex' || draft.surface !== 'chat' || entry.keptSetup) {
    return picked
  }
  if (picked.options?.fastMode && draft.choices.options?.serviceTier) {
    return { ...picked, options: { serviceTier: null, ...picked.options } }
  }
  if (picked.options?.serviceTier && draft.choices.options?.fastMode) {
    return { ...picked, options: { fastMode: null, ...picked.options } }
  }
  if (
    !picked.model ||
    picked.options?.serviceTier !== undefined ||
    picked.options?.fastMode !== undefined
  ) {
    return picked
  }
  const tier = codexChatSpeed(draft.choices.options)
  if (tier && entry.catalog.origin !== 'unknown') {
    const { models } = entry.catalog
    const from =
      draft.choices.model ?? entry.structured.model ?? models.find((m) => m.isDefault)?.id
    if (from && from !== picked.model) {
      const current = tier.serviceTier ?? (tier.fastMode === 'true' ? 'fast' : 'default')
      const serviceTier = switchModelTier(models, from, picked.model, current)
      return { ...picked, options: { serviceTier, ...picked.options } }
    }
  }
  return tier ? { ...picked, options: { ...tier, ...picked.options } } : picked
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
      ? edit.patch.options?.effort === TEXT_ACTION_DEFAULT_MODEL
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
    withCodexChatSpeed(entry, draft, picked)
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
  const speedPicked =
    edit.kind === 'speed' ||
    (edit.kind === 'remove-chip' && (edit.key === 'serviceTier' || edit.key === 'fastMode'))
  const domain =
    patch.permissionMode && patch.permissionMode !== 'default'
      ? editAgentPickerPermission(entry, draft, patch.permissionMode)
      : speedPicked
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
    speedPicked ? { ...draft, speedPicked: true } : draft,
    result,
    result.effects,
    false,
    domain ? domain.arguments : draft.arguments !== undefined ? result.userArgs || null : undefined
  )
}
