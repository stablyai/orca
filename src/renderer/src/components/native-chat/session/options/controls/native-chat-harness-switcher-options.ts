import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentDedicatedChoices } from '../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'

export function switchOptionsFromChoices(
  choices: AgentDedicatedChoices
): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries({ model: choices.model, ...choices.options })) {
    if (typeof value === 'string' && value.length > 0) {
      result[key] = value
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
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

// What a pick carries; other live rows (permission, mode) keep their own controls.
const PICKED_IDS = new Set(['model', 'effort', 'fastMode', 'serviceTier'])

const descriptorValue = (row: SessionOptionDescriptor): string | undefined =>
  row.kind.type === 'boolean'
    ? String(row.kind.currentValue)
    : (row.fallbackModel ?? row.kind.currentValue)

/** The dropdown's value: the pick of another agent, else the running session's own setup. */
export function harnessSwitcherValue(
  picked: StructuredAgentSessionTargetSelection | undefined,
  activeAgent: string,
  live: readonly SessionOptionDescriptor[]
): AgentPickerDraft | undefined {
  const { model, ...options } = picked
    ? (picked.options ?? {})
    : Object.fromEntries(
        live.flatMap((row) => {
          const value = descriptorValue(row)
          return value && PICKED_IDS.has(row.id) && row.valueSource !== 'unknown'
            ? [[row.id, value]]
            : []
        })
      )
  const agent = picked?.agent ?? activeAgent
  if (!isTuiAgent(agent)) {
    return undefined
  }
  return { agent, surface: 'chat', choices: { ...(model ? { model } : {}), options } }
}

/** A pick of the running agent: what applies now (model first, so its levels apply to it), and
 *  what the session can't set live, which the next send carries instead. */
export function liveHarnessPick(
  picked: Record<string, string> | undefined,
  live: readonly SessionOptionDescriptor[]
): {
  writes: [SessionOptionDescriptor, SessionOptionValue][]
  leftover: Record<string, string> | undefined
} {
  const writes: [SessionOptionDescriptor, SessionOptionValue][] = []
  const leftover: Record<string, string> = {}
  const entries = Object.entries(picked ?? {}).filter(([id]) => PICKED_IDS.has(id))
  for (const [id, value] of entries.sort(
    ([a], [b]) => Number(b === 'model') - Number(a === 'model')
  )) {
    const row = live.find((candidate) => candidate.id === id)
    if (!row?.settable || row.action) {
      leftover[id] = value
    } else if (descriptorValue(row) !== value) {
      writes.push([row, row.kind.type === 'boolean' ? value === 'true' : value])
    }
  }
  return { writes, leftover: Object.keys(leftover).length > 0 ? leftover : undefined }
}

export function buildHarnessSwitcherChatEntries(
  entries: AgentPickerEntry[],
  activeAgent: string,
  selectedAgent: string,
  liveEffort?: string
): AgentPickerEntry[] {
  const filtered = entries
    .filter(
      (entry) =>
        entry.surfaces.includes('chat') ||
        entry.agent === activeAgent ||
        entry.agent === selectedAgent
    )
    // A Default level can't be set on a running session, so its level stands in as the default.
    .map((entry) =>
      entry.agent === activeAgent && liveEffort
        ? {
            ...entry,
            structured: {
              ...entry.structured,
              options: { ...entry.structured.options, effort: liveEffort }
            }
          }
        : entry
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
