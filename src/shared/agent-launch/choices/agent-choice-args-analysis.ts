import {
  agentChoiceCliForms,
  permissionOptionInventory
} from '../permissions/agent-permission-args'
import type { AgentStartupShell } from '../startup/tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentChoiceCliForm, ChoiceOccurrence } from './agent-launch-choices'
import { choiceAgreement } from './agent-choice-args-agreement'
import { cutChoiceOccurrences, type ChoiceCut } from './agent-choice-args-cut'
import {
  readChoiceArgs,
  type ChoiceArgsReading,
  type ChoiceArgsSource
} from './agent-choice-args-reading'
import { matchChoiceForm } from './agent-choice-form-match'
import { readChoiceSettingsForms, type ChoiceSettingsForms } from './agent-choice-settings-forms'
import { findOptionOccurrence } from '../../cli/command-option-occurrence'

export type { ChoiceOccurrence } from './agent-launch-choices'

/** Every cut uses the original spans and preserves operand roles in its consuming grammar. */
export function analyzeChoiceArgs(
  agent: TuiAgent,
  text: string,
  grammars: readonly AgentStartupShell[],
  generatedCarriers: readonly ChoiceOccurrence[] = []
) {
  let forms = agentChoiceCliForms(agent)
  const source = { agent, text, grammars, inventory: permissionOptionInventory(agent) }
  const readings = grammars.map((shell) => readChoiceArgs(source, shell))
  const settings = readChoiceSettingsForms(agent, forms, readings)
  if (
    agent === 'gajae-code' &&
    readings.some(
      (reading) =>
        reading && findOptionOccurrence(reading.parsed.tokens, ['--default', '--provider'], true)
    )
  ) {
    // These switches change what a GJC selector does; keep the recipe in Arguments.
    settings.opaqueKeys.add('model')
    forms = forms.filter(({ key }) => key !== 'model')
  }
  return {
    occurrences: readings.every((reading) => reading !== null)
      ? choiceOccurrences(source, readings, forms, settings, generatedCarriers)
      : [],
    cut: (selected: readonly ChoiceCut[]) => cutChoiceOccurrences(source, readings, selected),
    opaqueKeys: settings.opaqueKeys
  }
}

function choiceOccurrences(
  source: ChoiceArgsSource,
  readings: readonly ChoiceArgsReading[],
  forms: readonly { key: string; form: AgentChoiceCliForm }[],
  settings: ChoiceSettingsForms,
  generatedCarriers: readonly ChoiceOccurrence[]
): ChoiceOccurrence[] {
  const first = readings[0]
  const { tokens, spans } = first.parsed
  const occurrences: ChoiceOccurrence[] = []
  for (let index = 0; index < tokens.length; index++) {
    const role = first.analysis.roles[index]
    if (role?.startsWith('value:') || role === 'positional' || role === 'terminator') {
      continue
    }
    const seen = new Set<string>()
    for (const entry of forms) {
      const { key } = entry
      const match = seen.has(key) ? null : matchChoiceForm(source, first, index, entry, settings)
      if (!match) {
        continue
      }
      seen.add(key)
      const { count, value, valueType, replacement } = match
      const agreement = choiceAgreement(source, readings, index, key, match, generatedCarriers)
      const { start } = spans[index]
      occurrences.push({
        key,
        value,
        valueType,
        words: tokens.slice(index, index + count),
        start,
        end: spans.slice(index, index + count).at(-1)?.end ?? start,
        lift: match.lift && agreement.owned,
        owned: agreement.owned,
        source: agreement.source && valueType !== undefined,
        ...(replacement !== undefined ? { replacement } : {})
      })
    }
  }
  return occurrences
}
