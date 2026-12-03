import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentDedicatedChoices } from '../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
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
): { agent: string; options?: Record<string, string> } | null {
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
  return {
    agent: next,
    options: switchOptionsFromChoices(agentPickerEffectiveChoices(entry, draft))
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
  onNotePick: () => void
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
    void harnessSwitch.switchTo(pick.agent, pick.options)
  }
}

export function pendingDraftForEntry(
  entry: AgentPickerEntry,
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | undefined
): AgentPickerDraft | undefined {
  if (!pendingSwitch) {
    return undefined
  }
  const options: Record<string, string> = {}
  if (pendingSwitch.effort) {
    options.effort = pendingSwitch.effort
  }
  if (pendingSwitch.fastMode) {
    options.fastMode = pendingSwitch.fastMode
  }
  if (pendingSwitch.serviceTier) {
    options.serviceTier = pendingSwitch.serviceTier
  }
  return {
    agent: entry.agent,
    surface: 'chat',
    choices: {
      ...(pendingSwitch.model ? { model: pendingSwitch.model } : {}),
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

export type LiveHarnessModelPane = {
  draft: AgentPickerDraft
  apply: (draft: AgentPickerDraft) => void
  settable: boolean
}
