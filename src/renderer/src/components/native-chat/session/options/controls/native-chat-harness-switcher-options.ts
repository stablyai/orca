import type { AgentPickerEdit } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { shallow } from 'zustand/shallow'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentDedicatedChoices } from '../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { agentLaunchSetupState } from '../../../../agent/agent-launch-setup-state'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import {
  filterAgentPickerEntries,
  type AgentPickerSetup
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-search'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

export function switchOptionsFromChoices(
  choices: AgentDedicatedChoices
): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  if (typeof choices.model === 'string' && choices.model.length > 0) {
    result.model = choices.model
  }
  if (choices.options) {
    for (const [key, value] of Object.entries(choices.options)) {
      if (typeof value === 'string' && value.length > 0) {
        result[key] = value
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** The rail's matching agents, from the same results the list shows (one search per keystroke). */
export function matchingHarnessSearchAgents(
  entries: readonly AgentPickerEntry[],
  query: string,
  results: readonly AgentPickerSetup[]
): string[] | undefined {
  if (!query.trim()) {
    return undefined
  }
  return [
    ...new Set([
      ...filterAgentPickerEntries(entries, query).map((entry) => entry.agent),
      ...results.map((result) => result.entry.agent)
    ])
  ]
}

/**
 * What picking an agent in the composer's rail does: another agent becomes the pending switch with
 * its default model and effort, the active one cancels a pending switch, and the selected one is a no-op.
 */
export function harnessRailPick(
  next: string,
  activeAgent: string,
  selectedAgent: string,
  entry: AgentPickerEntry | undefined,
  /** A switch request in flight, which `selectedAgent` doesn't show yet. */
  switching = false
): { agent: string; options?: Record<string, string>; modelLabel?: string } | null {
  if (next === activeAgent && (selectedAgent !== activeAgent || switching)) {
    return { agent: activeAgent }
  }
  if (next === selectedAgent) {
    return null
  }
  // An agent without chat is only browsed; its pane says why it can't be picked.
  if (!entry?.surfaces.includes('chat')) {
    return null
  }
  // Unread workspace defaults are left to the host rather than replaced by built-in ones.
  if (entry.structuredDefaultsPending) {
    return { agent: next }
  }
  const draft: AgentPickerDraft = { agent: entry.agent, surface: 'chat', choices: {} }
  // The model and effort its pane checks, so the composer shows what the next message runs on.
  const shown = agentLaunchSetupState(entry, draft)
  const model = shown.models.find((candidate) => candidate.id === shown.currentModel)
  const effort = shown.optionRows.find((row) => row.id === 'effort')?.kind
  const options = {
    ...(shown.currentModel ? { model: shown.currentModel } : {}),
    ...(effort?.type === 'select' && typeof effort.currentValue === 'string'
      ? { effort: effort.currentValue }
      : {}),
    ...switchOptionsFromChoices(agentPickerEffectiveChoices(entry, draft))
  }
  return {
    agent: next,
    ...(Object.keys(options).length ? { options } : {}),
    ...(model ? { modelLabel: model.label } : {})
  }
}

/** Applies a rail pick: noted for focus return, then switched for the next message. */
export function commitHarnessRailPick(
  next: string,
  harnessSwitch: Pick<
    NativeChatHarnessSwitchControl,
    'activeAgent' | 'selectedAgent' | 'switching' | 'switchTo'
  >,
  entries: readonly AgentPickerEntry[],
  onNotePick: () => void,
  /** The host refused or couldn't take the switch; the rail goes back to the selected agent. */
  onRefused: () => void
): void {
  const pick = harnessRailPick(
    next,
    harnessSwitch.activeAgent,
    harnessSwitch.selectedAgent,
    entries.find((entry) => entry.agent === next),
    harnessSwitch.switching
  )
  if (pick) {
    onNotePick()
    void harnessSwitch.switchTo(pick.agent, pick.options).then((ok) => ok || onRefused())
  }
}

/** A staged pick's switch options (model plus option values), from a queued switch. */
export function stagedHarnessSwitchOptions(
  agent: string,
  harnessSwitch: Pick<NativeChatHarnessSwitchControl, 'pendingSwitch'>
): Readonly<Record<string, string>> | undefined {
  const pending = harnessSwitch.pendingSwitch
  if (pending?.agent !== agent) {
    return undefined
  }
  const options: Record<string, string> = {}
  for (const key of ['model', 'effort', 'fastMode', 'serviceTier'] as const) {
    const value = pending[key]
    if (value) {
      options[key] = value
    }
  }
  return options
}

/** The draft a staged pick reopens on; the inverse of `switchOptionsFromChoices`. */
export function stagedDraftForEntry(
  entry: AgentPickerEntry,
  staged: Readonly<Record<string, string>> | undefined
): AgentPickerDraft | undefined {
  if (!staged) {
    return undefined
  }
  const { model, ...options } = staged
  return {
    agent: entry.agent,
    surface: 'chat',
    choices: {
      ...(model ? { model } : {}),
      ...(Object.keys(options).length > 0 ? { options } : {})
    }
  }
}

export function isInlineHarnessOptionRow(descriptor: SessionOptionDescriptor): boolean {
  return (
    (descriptor.category === 'thought_level' && descriptor.kind.type === 'select') ||
    descriptor.id === 'fastMode' ||
    descriptor.id === 'serviceTier'
  )
}

export function buildHarnessSwitcherChatEntries(
  entries: AgentPickerEntry[],
  activeAgent: string,
  selectedAgent: string,
  /** Every agent in menu order, so the live agent keeps its place in the rail when picks switch it. */
  agentOrder?: readonly string[]
): AgentPickerEntry[] {
  const filtered = entries.filter(
    (entry) =>
      entry.surfaces.includes('chat') ||
      entry.agent === activeAgent ||
      entry.agent === selectedAgent
  )
  if (isTuiAgent(activeAgent) && !filtered.some((entry) => entry.agent === activeAgent)) {
    const active: AgentPickerEntry = {
      agent: activeAgent,
      label: structuredAgentLabel(activeAgent),
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' },
      catalogRead: 'settled'
    }
    const rank = (agent: string) => agentOrder?.indexOf(agent) ?? -1
    const at =
      rank(activeAgent) < 0
        ? 0
        : filtered.findIndex((entry) => rank(entry.agent) > rank(activeAgent))
    return at < 0
      ? [...filtered, active]
      : [...filtered.slice(0, at), active, ...filtered.slice(at)]
  }
  return filtered
}

/**
 * Whether a draft edit in another agent's pane is committed, and whether that closes the picker.
 * Effort is a slider stepped by arrow keys, so no edit here closes it; a model pick or Use does.
 */
export function harnessDraftEditCommit(edit: AgentPickerEdit['kind']): { close: boolean } | null {
  return edit === 'choice' || edit === 'speed' ? { close: false } : null
}

/** The pill's options label; a pick of another agent shows through pendingSwitch, localized. */
export function harnessSwitchOptionsLabel(
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null,
  liveOptionsLabel: string,
  say: NativeChatSessionOptionSay
): string {
  if (!pendingSwitch) {
    return liveOptionsLabel
  }
  return pendingSwitch.effort
    ? nativeChatSessionChoiceShortLabel(
        { value: pendingSwitch.effort, label: pendingSwitch.effort },
        say,
        'effort'
      )
    : ''
}

export function switchModelLabel(
  entry: AgentPickerEntry,
  choices: AgentDedicatedChoices
): string | undefined {
  if (typeof choices.model !== 'string' || !entry.catalog || !('models' in entry.catalog)) {
    return undefined
  }
  return entry.catalog.models.find((item) => item.id === choices.model)?.label
}

/**
 * The live agent's pane in the switcher: its session's current model and inline options as a
 * draft, and edits applied back to the session. Undefined when the model is an action, not a list.
 */
export function liveHarnessModelPane(
  agent: AgentPickerEntry['agent'] | null,
  model: SessionOptionDescriptor,
  options: readonly SessionOptionDescriptor[],
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
): LiveHarnessModelPane | undefined {
  if (!agent || model.kind.type !== 'select' || model.action) {
    return undefined
  }
  const currentModel = model.fallbackModel ?? model.kind.currentValue
  const inline = options.filter(isInlineHarnessOptionRow)
  const current = new Map(
    inline.map((option) => [option.id, String(option.kind.currentValue ?? '')] as const)
  )
  const draft: AgentPickerDraft = {
    agent,
    surface: 'chat',
    choices: {
      ...(currentModel ? { model: currentModel } : {}),
      options: Object.fromEntries([...current].filter(([, value]) => value))
    }
  }
  const apply = (next: AgentPickerDraft) => {
    const nextModel = next.choices.model
    if (typeof nextModel === 'string' && nextModel && nextModel !== currentModel) {
      onSetOption(model, nextModel)
    }
    for (const option of inline) {
      let value = next.choices.options?.[option.id]
      // A level picked back to Default leaves the draft; the session gets its own default value.
      if (
        value === undefined &&
        current.get(option.id) &&
        option.kind.type === 'select' &&
        option.kind.choices.some((choice) => choice.value === 'default')
      ) {
        value = 'default'
      }
      if (!option.settable || typeof value !== 'string' || value === current.get(option.id)) {
        continue
      }
      onSetOption(option, option.kind.type === 'boolean' ? value === 'true' : value)
    }
  }
  // While a switched-to session starts, its options aren't settable yet; picks wait for it.
  return { draft, apply, settable: model.settable }
}

/** The shown draft moved onto the live session's model and options, or undefined when they agree. */
export function liveHarnessDraftDrift(
  shown: AgentPickerDraft,
  live: AgentPickerDraft
): AgentPickerDraft | undefined {
  if (
    shown.choices.model === live.choices.model &&
    shallow(shown.choices.options ?? {}, live.choices.options ?? {})
  ) {
    return undefined
  }
  const { model: _model, options: _options, ...rest } = shown.choices
  return {
    ...shown,
    choices: {
      ...rest,
      ...(live.choices.model ? { model: live.choices.model } : {}),
      ...(live.choices.options ? { options: live.choices.options } : {})
    }
  }
}

export type LiveHarnessModelPane = {
  draft: AgentPickerDraft
  apply: (draft: AgentPickerDraft) => void
  settable: boolean
}
