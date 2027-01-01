import { optionName } from '../permissions/agent-permission-args'
import { agentPermissionArgs } from '../permissions/tui-agent-permission-choice'
import { quoteStartupArg, tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import type { AgentChoiceCliForm, ChoiceOccurrence } from './agent-launch-choices'
import type { ChoiceArgsReading, ChoiceArgsSource } from './agent-choice-args-reading'
import type { ChoiceSettingsForms } from './agent-choice-settings-forms'
import { agentChoiceConfigValue } from './agent-choice-cli-apply'
import { agentChoiceConfigString } from './agent-choice-config-string'
import { readAgentChoiceSettings } from './agent-choice-settings'

/** What a form reads at one token, before the grammars are compared. */
export type ChoiceFormMatch = {
  /** Tokens the choice spans. */
  count: number
  value: string
  valueType: ChoiceOccurrence['valueType']
  lift: boolean
  replacement?: string
}

export function matchChoiceForm(
  source: ChoiceArgsSource,
  reading: ChoiceArgsReading,
  index: number,
  { key, form }: { key: string; form: AgentChoiceCliForm },
  settings: ChoiceSettingsForms
): ChoiceFormMatch | null {
  if (form.kind === 'recipe') {
    return matchRecipe(source, reading, index, form)
  }
  const { tokens } = reading.parsed
  const token = tokens[index]
  const name = optionName(source.agent, token)
  if (!form.names.includes(name)) {
    return null
  }
  const inline = token !== name
  const value = inline
    ? token.slice(name.length + (token[name.length] === '=' ? 1 : 0))
    : (tokens[index + 1] ?? '')
  const count = !inline && reading.analysis.roles[index + 1] === `value:${name}` ? 2 : 1
  const lift =
    form.lift !== 'never' &&
    (!inline || (token[name.length] === '=' && (name.startsWith('--') || name.length > 2))) &&
    !!value &&
    !value.startsWith('-')
  if (form.kind === 'value') {
    return form.recognizes?.(value) === false
      ? { count, value, valueType: undefined, lift: false }
      : { count, value: value ? (form.decode?.(value) ?? value) : value, valueType: 'string', lift }
  }
  if (form.kind === 'config') {
    const configValue = agentChoiceConfigValue(value, form.key)
    if (configValue === undefined) {
      return null
    }
    const decoded = agentChoiceConfigString(configValue)
    return decoded === undefined
      ? { count, value: configValue, valueType: undefined, lift: false }
      : { count, value: decoded, valueType: 'string', lift }
  }
  if (settings.effective.get(form)?.index !== index || settings.opaqueKeys.has(key)) {
    return null
  }
  const { [form.key]: choice, ...remaining } = readAgentChoiceSettings(value) ?? {}
  if (typeof choice !== 'boolean' && typeof choice !== 'string') {
    return null
  }
  return {
    count,
    value: String(choice),
    valueType: typeof choice === 'boolean' ? 'boolean' : 'string',
    lift,
    replacement: `${name} ${quoteStartupArg(JSON.stringify(remaining), source.grammars[0])}`
  }
}

function matchRecipe(
  { agent, text }: ChoiceArgsSource,
  { parsed }: ChoiceArgsReading,
  index: number,
  form: Extract<AgentChoiceCliForm, { kind: 'recipe' }>
): ChoiceFormMatch | null {
  if (!form.words.every((word, offset) => parsed.tokens[index + offset] === word)) {
    return null
  }
  const recipe = agentPermissionArgs(agent, form.value)
  const parsedRecipe = tokenizeStartupCommand(recipe, 'posix')
  return {
    count: form.words.length,
    value: form.value,
    valueType: 'string',
    lift:
      parsedRecipe.ok &&
      parsedRecipe.spans.every(
        (span, offset) =>
          text.slice(parsed.spans[index + offset].start, parsed.spans[index + offset].end) ===
          recipe.slice(span.start, span.end)
      )
  }
}
