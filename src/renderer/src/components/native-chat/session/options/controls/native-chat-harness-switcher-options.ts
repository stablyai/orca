import type { AgentPickerEdit } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentDedicatedChoices } from '../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentId } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'

/** Composer-side summary of a picked target agent before the next send commits the switch. */
export type NativeChatComposerPickedSwitch = {
  agent: StructuredAgentId
  model?: string
  effort?: string
  fastMode?: string
  serviceTier?: string
}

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

export function pendingDraftForEntry(
  entry: AgentPickerEntry,
  pendingSwitch: NativeChatComposerPickedSwitch | undefined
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
  selectedAgent: string
): AgentPickerEntry[] {
  const filtered = entries.filter(
    (entry) =>
      entry.surfaces.includes('chat') ||
      entry.agent === activeAgent ||
      entry.agent === selectedAgent
  )
  if (isTuiAgent(activeAgent) && !filtered.some((entry) => entry.agent === activeAgent)) {
    return [
      {
        agent: activeAgent,
        label: structuredAgentLabel(activeAgent),
        rows: [],
        surfaces: ['chat'],
        defaultSurface: 'chat',
        terminal: {},
        structured: {},
        catalog: { origin: 'unknown' },
        catalogRead: 'settled'
      },
      ...filtered
    ]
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
  pendingSwitch: NativeChatComposerPickedSwitch | null,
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
