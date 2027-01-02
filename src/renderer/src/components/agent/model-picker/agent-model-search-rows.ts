import type { Translate } from '@/i18n/use-translate'
import type {
  AgentModelPickerRow as Row,
  AgentModelPickerSectionContent as Section
} from '../AgentModelPickerSection'
import { pickerModelName, rowDetail } from '../agent-launch-model-label'
import { agentStartBlocked } from '../agent-model-start-detail'
import {
  AGENT_SETTINGS_CHOICE,
  choiceMatches,
  setupRowKey,
  type AgentPickerChoice
} from '../agent-picker-search-rows'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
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
  pick: (entry: AgentPickerEntry, patch?: AgentDedicatedChoices) => void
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
    // Two rows the label and detail leave alike still need their model id.
    const duplicate = (shownNames.get(shownName(setup)) ?? 0) > 1 ? setup.model.id : undefined
    const key = setupRowKey(setup)
    const named = setup.choices.options?.effort
    const effort = named && key === edited ? currentEffort : named
    const level = setup.model.efforts.find(({ value }) => value === effort)?.label
    return {
      ...agentRow(setup.entry),
      key,
      label: name,
      // The agent before the provider, which gives way first: two agents can list one model.
      detail: rowDetail(level, setup.entry.label, provider, duplicate),
      // A row that names a level is the pick only while that level is.
      current:
        agentPickerModelRowKey(setup.entry.agent, setup.model.id) === currentKey &&
        (!level || effort === currentEffort),
      legacy: setup.model.isLegacy,
      setup: { entry: setup.entry, patch: setup.choices },
      onSelect: () => pick(setup.entry, setup.choices)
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
    { key: 'found-others', rows: others.filter((row) => row.key !== AGENT_SETTINGS_CHOICE) },
    { key: AGENT_SETTINGS_CHOICE, rows: others.filter((row) => row.key === AGENT_SETTINGS_CHOICE) },
    // Enter takes the first row, so an agent that can't answer yet waits below everything else.
    agentSection('blocked-agents', agents.filter(agentStartBlocked))
  ]
  return sections.filter((section) => section.rows.length > 0)
}
