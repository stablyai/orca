import type { SessionOptionDescriptor } from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { modelPickerSections } from '../../../../../../shared/agent-session/options/model-catalog/legacy-agent-models'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { modelMenuRequestContext } from '@/runtime/native-chat/model-catalogs/model-menu-invalidation'
import { readModelMenuCatalog } from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import { agentLaunchSetupState } from '../../../agent/agent-launch-setup-state'
import { agentLaunchSetupModelRows } from '../../../agent/agent-launch-setup-option-rows'
import type { NativeChatHarnessSwitchControl } from '../../session/options/structured/use-native-chat-harness-switch'
import {
  buildHarnessSwitcherChatEntries,
  harnessSwitcherValue
} from '../../session/options/controls/native-chat-harness-switcher-options'

async function harnessModels(
  harness: NativeChatHarnessSwitchControl,
  model: SessionOptionDescriptor,
  current: string,
  signal: AbortSignal
) {
  const { activeAgent, selectedAgent, target, worktreeId } = harness
  if (
    activeAgent !== 'codex' ||
    selectedAgent !== activeAgent ||
    harness.unavailable ||
    harness.switching ||
    harness.pendingSwitch ||
    harness.queuedSwitch
  ) {
    return []
  }
  let entries = harness.entries
  if (!entries) {
    if (!target) {
      return []
    }
    const worktree =
      worktreeId && worktreeId !== FLOATING_TERMINAL_WORKTREE_ID ? `id:${worktreeId}` : undefined
    const generation = modelMenuRequestContext(target)
    const catalog = await readModelMenuCatalog(
      { target, agent: activeAgent, worktree },
      false,
      signal
    )
    if (modelMenuRequestContext(target) !== generation) {
      return []
    }
    if (!catalog || catalog.origin === 'unknown') {
      return []
    }
    const [entry] = buildHarnessSwitcherChatEntries([], activeAgent, selectedAgent)
    if (!entry) {
      return []
    }
    entries = [{ ...entry, catalog }]
  }
  const active = entries.find((item) => item.agent === activeAgent)
  if (!active || active.catalog.origin === 'unknown' || active.catalogRead === 'pending') {
    return []
  }
  const entry = buildHarnessSwitcherChatEntries(
    entries,
    activeAgent,
    selectedAgent,
    undefined,
    model
  ).find((item) => item.agent === activeAgent)
  const draft = harnessSwitcherValue(undefined, activeAgent, [model])
  if (!entry || !draft) {
    return []
  }
  const state = agentLaunchSetupState(entry, draft)
  if (state.modelDisabled || state.modelInArguments || state.currentModel !== current) {
    return []
  }
  const expanded = state.models.some((row) => row.id === current && row.isLegacy)
  const list = agentLaunchSetupModelRows(state.models, current, '', expanded, false)
  return [...list.rows, ...list.legacyRows].filter((row) => !row.unlisted).map((row) => row.id)
}

export async function adjacentComposerModel(
  model: SessionOptionDescriptor,
  step: number,
  harness: NativeChatHarnessSwitchControl | null | undefined,
  signal: AbortSignal
) {
  if (model.kind.type !== 'select') {
    return undefined
  }
  const current = model.fallbackModel ?? model.kind.currentValue
  if (!current) {
    return undefined
  }
  const choices = model.kind.choices
  let ids: string[]
  if (harness) {
    ids = await harnessModels(harness, model, current, signal)
  } else {
    const sections = modelPickerSections({
      models: choices,
      current,
      expanded: choices.some((choice) => choice.value === current && choice.legacy)
    })
    ids = [...sections.rows, ...(sections.legacy?.rows ?? [])].map((choice) => choice.value)
  }
  // The launch catalog can include models this session cannot select.
  const available = new Set(
    choices.filter((choice) => !choice.hidden).map((choice) => choice.value)
  )
  const distinct = [...new Set(ids)].filter((id) => available.has(id))
  const index = distinct.indexOf(current)
  return index === -1 ? undefined : distinct[index + step]
}
