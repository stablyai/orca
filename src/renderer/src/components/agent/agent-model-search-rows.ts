import type { Translate } from '@/i18n/use-translate'
import type {
  AgentModelPickerRow as Row,
  AgentModelPickerSectionContent as Section
} from './AgentModelPickerSection'
import { pickerModelName, rowDetail } from './agent-launch-model-label'
import { agentStartBlocked } from './agent-model-start-detail'
import { choiceMatches, setupRowKey, type AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerEntry,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import {
  isUltracodeEffort,
  ULTRACODE_DEFAULT_EFFORT
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { nativeChatSessionChoiceLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { searchAgentPickerModelsForgivingly } from '#shared/agent-launch/picker/agent-launch-picker-forgiving-search'
import { agentMenuRowTooOld } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { filterAgentPickerEntries } from '#shared/agent-launch/picker/agent-launch-picker-search'
import { agentPickerModelRowKey } from '#shared/agent-launch/picker/agent-launch-picker-groups'

/** What a search lists: models, agents it names that have none to list, and other choices. */
export function agentModelSearchSections({
  entries,
  query,
  currentKey,
  currentEffort,
  edited,
  choices,
  blankTerminal,
  agentRow,
  choiceRow,
  pick,
  t
}: {
  entries: AgentPickerEntry[]
  query: string
  currentKey: string | undefined
  currentEffort: string | undefined
  /** The row whose level was changed since, so it names the new one. */
  edited: string | undefined
  choices: readonly AgentPickerChoice[]
  blankTerminal: AgentPickerChoice | undefined
  agentRow: (entry: AgentPickerEntry) => Row
  choiceRow: (choice: AgentPickerChoice, detail?: string) => Row
  pick: (
    entry: AgentPickerEntry,
    patch?: AgentDedicatedChoices,
    surface?: AgentPickerSurface
  ) => void
  t: Translate
}): Section[] {
  const setups = searchAgentPickerModelsForgivingly(entries, query)
  const withModels = new Set(setups.map((setup) => setup.entry.agent))
  const agents = filterAgentPickerEntries(entries, query).filter(
    (found) =>
      !withModels.has(found.agent) &&
      (found.surfaces.length > 0 || found.rows.some(agentMenuRowTooOld))
  )
  const shownNames = new Map<string, number>()
  const shownName = (setup: (typeof setups)[number]): string => {
    const { name, provider } = pickerModelName(setup.entry, setup.model)
    return JSON.stringify([setup.entry.agent, name, provider, setup.choices.options?.effort])
  }
  for (const setup of setups) {
    shownNames.set(shownName(setup), (shownNames.get(shownName(setup)) ?? 0) + 1)
  }
  const models = setups.map((setup): Row => {
    const { name, provider } = pickerModelName(setup.entry, setup.model)
    const source = (shownNames.get(shownName(setup)) ?? 0) > 1 ? setup.model.id : provider
    const key = setupRowKey(setup)
    const named = setup.effort
    const shown = named && key === edited ? currentEffort : named?.value
    const level =
      named &&
      shown &&
      nativeChatSessionChoiceLabel(
        shown === named.value ? named : { value: shown, label: shown },
        say,
        'effort'
      )
    return {
      ...agentRow(setup.entry),
      key,
      label: name,
      // The agent before the provider, which gives way first: two agents can list one model.
      detail: rowDetail(level, setup.entry.label, source),
      // A row that names a level is the pick only while that level is.
      current:
        agentPickerModelRowKey(setup.entry.agent, setup.model.id) === currentKey &&
        (!level ||
          shown === currentEffort ||
          // Ultracode alone names no level, so any level with it on is this row.
          (shown === ULTRACODE_DEFAULT_EFFORT && isUltracodeEffort(currentEffort))),
      legacy: setup.model.isLegacy,
      setup: { entry: setup.entry, patch: setup.choices, surface: setup.surface },
      onSelect: () => pick(setup.entry, setup.choices, setup.surface)
    }
  })
  const others = [
    ...choices
      .filter((choice) =>
        choiceMatches(
          { ...choice, label: [choice.label, choice.searchDetail].filter(Boolean).join(' ') },
          query
        )
      )
      .map((choice) => choiceRow(choice, choice.searchDetail)),
    ...(blankTerminal && choiceMatches(blankTerminal, query) ? [choiceRow(blankTerminal)] : [])
  ]
  const agentSection = (key: string, found: typeof agents): Section => ({
    key,
    title: t('agentPicker.agents', 'Agents'),
    rows: found.map(agentRow)
  })
  const sections: Section[] = [
    agentSection(
      'ready-agents',
      agents.filter((found) => !agentStartBlocked(found))
    ),
    {
      key: 'found-models',
      title: agents.length ? t('agentPicker.models', 'Models') : undefined,
      rows: models
    },
    { key: 'found-others', rows: others },
    // Enter takes the first row, so an agent that can't answer yet waits below everything else.
    agentSection('blocked-agents', agents.filter(agentStartBlocked))
  ]
  return sections.filter((section) => section.rows.length > 0)
}
