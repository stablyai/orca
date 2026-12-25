import { analyzeAgentChoiceArgs } from '../choices/agent-choice-args'
import {
  agentArgsSetPermission,
  analyzeAgentChoiceWords
} from '../permissions/agent-permission-args'
import {
  agentPermissionArgs,
  agentPermissionChoices,
  type AgentPermissionChoice
} from '../permissions/tui-agent-permission-choice'
import type { TuiAgent } from '../catalog/tui-agent'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import { agentPickerArgumentsText } from './agent-launch-picker-authority'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'

/** Read alone, because an unknown word earlier in Arguments leaves the option's words unassigned. */
function leadingOptionWords(agent: TuiAgent, tokens: readonly string[]): readonly string[] {
  const { roles } = analyzeAgentChoiceWords(agent, tokens)
  const end = roles.findIndex((role, index) => index > 0 && !role.startsWith('value:'))
  return end === -1 ? tokens : tokens.slice(0, end)
}

function permissionOptionValue([option, ...values]: readonly string[]): string {
  return option.includes('=') ? option.split('=').slice(1).join('=') : values.join(' ')
}

/** Keep opaque Arguments literal; only separate spans the common analyzer can cut safely. */
export function agentPickerArgumentPermission(entry: AgentPickerEntry, draft: AgentPickerDraft) {
  const text = agentPickerArgumentsText(entry, draft)
  if (text === undefined) {
    return undefined
  }
  const parsed = tokenizeStartupCommand(text, 'posix')
  if (!parsed.ok) {
    return { flag: text, value: text, remainingArguments: text, opaque: true, ranges: [] }
  }
  if (!agentArgsSetPermission(entry.agent, text)) {
    return undefined
  }
  const analysis = analyzeAgentChoiceArgs(entry.agent, text)
  const { roles, carrierIndices } = analyzeAgentChoiceWords(entry.agent, parsed.tokens)
  const recipe = analysis.occurrences.find((item) => item.key === 'permissionMode' && item.owned)
  const choice = agentPermissionChoices(entry.agent).find((choice) => choice === recipe?.value)
  const ranges = carrierIndices.map((index) => {
    const name = roles[index]?.slice('option:'.length)
    let end = index
    while (roles[end + 1] === `value:${name}`) {
      end++
    }
    return {
      key: 'permissionMode',
      value: '',
      words: parsed.tokens.slice(index, end + 1),
      start: parsed.spans[index].start,
      end: parsed.spans[end].end,
      lift: false,
      owned: false
    }
  })
  const flag = ranges.map(({ start, end }) => text.slice(start, end)).join(' ')
  const at = carrierIndices[0]
  const optionWords =
    roles[at] === 'uncertain'
      ? leadingOptionWords(entry.agent, parsed.tokens.slice(at))
      : ranges[0]?.words
  const value =
    choice ?? ((carrierIndices.length === 1 && permissionOptionValue(optionWords)) || flag)
  const remainingArguments = carrierIndices.some((index) => roles[index] === 'uncertain')
    ? null
    : analysis.cut(ranges)
  return {
    flag,
    value,
    choice,
    remainingArguments: remainingArguments ?? text,
    opaque: remainingArguments === null,
    ranges
  }
}

export function agentPickerPermissionValue(entry: AgentPickerEntry, draft: AgentPickerDraft) {
  const carrier = agentPickerArgumentPermission(entry, draft)
  if (carrier && (draft.arguments !== undefined || draft.surface === 'terminal')) {
    return carrier.value
  }
  return (
    draft.choices.permissionMode ??
    (draft.surface === 'chat' ? entry.structured : entry.terminal).permissionMode
  )
}

export function editAgentPickerPermission(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  permissionMode: AgentPermissionChoice
): AgentPickerDraft {
  const text = agentPickerArgumentsText(entry, draft)
  if (text === undefined || !entry.surfaces.includes('terminal')) {
    return { ...draft, choices: { ...draft.choices, permissionMode } }
  }
  const carrier = agentPickerArgumentPermission(entry, draft)
  return {
    ...draft,
    choices: { ...draft.choices, permissionMode },
    ...(entry.ownerKey ? { argumentsOwner: entry.ownerKey } : {}),
    // Opaque carriers retain the existing compiler's precedence; never fabricate a span.
    arguments: carrier?.opaque
      ? text
      : [agentPermissionArgs(entry.agent, permissionMode), carrier?.remainingArguments ?? text]
          .filter(Boolean)
          .join(' ') || null
  }
}

export function editAgentPickerPermissionArguments(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  text: string
): AgentPickerDraft {
  if (agentPickerArgumentsText(entry, draft) === undefined) {
    return draft
  }
  const next = {
    ...draft,
    arguments: text || null,
    ...(entry.ownerKey ? { argumentsOwner: entry.ownerKey } : {})
  }
  const carrier = agentPickerArgumentPermission(entry, next)
  const permissionMode = carrier?.choice ?? (!carrier ? 'own' : undefined)
  const { permissionMode: _previous, ...choices } = draft.choices
  return { ...next, choices: { ...choices, ...(permissionMode ? { permissionMode } : {}) } }
}
