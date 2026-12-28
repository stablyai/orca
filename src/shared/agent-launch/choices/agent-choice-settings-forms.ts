import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentChoiceCliForm } from './agent-launch-choices'
import type { ChoiceArgsReading } from './agent-choice-args-reading'
import { agentChoiceSettingsOccurrences, readAgentChoiceSettings } from './agent-choice-settings'

type SettingsOccurrence = ReturnType<typeof agentChoiceSettingsOccurrences>[number]

export type ChoiceSettingsForms = {
  /** The settings argument each form reads; earlier ones are shadowed. */
  effective: ReadonlyMap<AgentChoiceCliForm, SettingsOccurrence>
  /** Choices whose settings argument cannot be read the same way in every grammar. */
  opaqueKeys: Set<string>
}

export function readChoiceSettingsForms(
  agent: TuiAgent,
  forms: readonly { key: string; form: AgentChoiceCliForm }[],
  readings: readonly (ChoiceArgsReading | null)[]
): ChoiceSettingsForms {
  const first = readings[0]
  const effective = new Map<AgentChoiceCliForm, SettingsOccurrence>()
  const opaqueKeys = new Set<string>()
  for (const { key, form } of forms) {
    if (form.kind !== 'settings') {
      continue
    }
    if (!first) {
      opaqueKeys.add(key)
      continue
    }
    const occurrence = agentChoiceSettingsOccurrences(agent, form.names, first.parsed.tokens).at(-1)
    if (!occurrence) {
      continue
    }
    effective.set(form, occurrence)
    if (!isReadable(occurrence, first, readings)) {
      opaqueKeys.add(key)
    }
  }
  return { effective, opaqueKeys }
}

function isReadable(
  { index, consumed, value }: SettingsOccurrence,
  first: ChoiceArgsReading,
  readings: readonly (ChoiceArgsReading | null)[]
): boolean {
  if (
    !readAgentChoiceSettings(value) ||
    !first.analysis.optionIndices.has(index) ||
    first.analysis.roles[index] === 'uncertain'
  ) {
    return false
  }
  const offsets = Array.from({ length: consumed }, (_, offset) => offset)
  return readings.every((reading) => {
    const at = reading?.offsets.get(first.parsed.spans[index].start)
    return (
      reading !== null &&
      at !== undefined &&
      offsets.every(
        (offset) =>
          reading.parsed.spans[at + offset]?.end === first.parsed.spans[index + offset].end &&
          reading.parsed.tokens[at + offset] === first.parsed.tokens[index + offset]
      )
    )
  })
}
