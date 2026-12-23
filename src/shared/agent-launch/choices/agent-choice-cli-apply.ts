import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { AgentChoiceCliForm } from './agent-launch-choices'
import type { CatalogOptionApply } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { mergeAgentChoiceSettings, withoutInlineAgentChoiceSettings } from './agent-choice-settings'
import { removeAgentArgOption } from '../../agent-session/options/launch/agent-session-option-agent-args'

type ChoiceCliArgumentForm = Exclude<AgentChoiceCliForm, { kind: 'recipe' }>

// Bare TOML 1.0 keywords starting with [A-Za-z_] parse as non-string scalars and must be quoted.
const BARE_TOML_SCALAR_KEYWORDS = new Set(['true', 'false', 'inf', 'nan'])

export function agentChoiceConfigValue(value: string, key: string): string | undefined {
  const separator = value.indexOf('=')
  return separator !== -1 && value.slice(0, separator).trim() === key
    ? value.slice(separator + 1)
    : undefined
}

export function agentChoiceConfigCanonicalString(value: string): string | undefined {
  return /^[A-Za-z_][A-Za-z0-9_./:-]*$/.test(value) && !BARE_TOML_SCALAR_KEYWORDS.has(value)
    ? value
    : undefined
}

function configString(value: string): string {
  return agentChoiceConfigCanonicalString(value) ?? JSON.stringify(value)
}

/** The declared grammar owns both forward spelling and conflicting argument removal. */
export function agentChoiceCliApply(
  agent: AgentType,
  forms: readonly [ChoiceCliArgumentForm, ...ChoiceCliArgumentForm[]],
  emitted: string
): CatalogOptionApply {
  const encoder = forms.find((form) => form.names.includes(emitted)) ?? forms[0]
  return {
    cli: forms,
    launchArgs: (value, trailing = []) =>
      encoder.kind === 'settings'
        ? mergeAgentChoiceSettings(agent, encoder.names, trailing, encoder.key, value)
        : encoder.kind === 'config'
          ? [emitted, `${encoder.key}=${configString(String(value))}`]
          : [emitted, String(value)],
    removeAgentArgs: (tokens) =>
      forms.reduce(
        (kept, form) =>
          form.kind === 'settings'
            ? withoutInlineAgentChoiceSettings(agent, form.names, kept)
            : removeAgentArgOption(
                agent,
                kept,
                form.names,
                form.kind === 'config'
                  ? (value) => agentChoiceConfigValue(value ?? '', form.key) !== undefined
                  : undefined
              ),
        [...tokens]
      )
  }
}
