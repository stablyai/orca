import type { Translate } from '@/i18n/use-translate'
import type {
  AgentModelPickerRow as Row,
  AgentModelPickerSectionContent as Section
} from '../AgentModelPickerSection'
import {
  AGENT_SETTINGS_CHOICE,
  choiceMatches,
  type AgentPickerChoice
} from '../agent-picker-search-rows'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentPickerModel } from '#shared/agent-launch/picker/agent-launch-picker'
import { splitAgentPickerGroupModels } from '#shared/agent-launch/picker/agent-launch-picker-groups'
import { AGENT_PICKER_SEARCH_LIMIT } from '#shared/agent-launch/picker/agent-launch-picker-search'
import { customChatFoldedWordsMatch } from '../picker-catalog/custom-chat-picker'

/** Custom ACP chat choices have no launch-profile entries, so they are split from other choices. */
export function splitCustomChatChoices(choices: readonly AgentPickerChoice[]): {
  customChoices: readonly AgentPickerChoice[]
  plainChoices: readonly AgentPickerChoice[]
} {
  const isCustom = (choice: AgentPickerChoice): boolean =>
    choice.customChat !== undefined || choice.id.startsWith('custom:')
  return {
    customChoices: choices
      .filter(isCustom)
      .map((choice) => ({ ...choice, icon: choice.iconAt?.(16) ?? choice.icon })),
    plainChoices: choices.filter((choice) => !isCustom(choice))
  }
}

/** Sections that stay below the custom agents. */
const TRAILING_SECTIONS: ReadonlySet<string> = new Set([
  'blank',
  AGENT_SETTINGS_CHOICE,
  'blocked-agents'
])

/** Model rows for custom ACP chat choices, placed under the agent in use on the home list and after
 *  the found models, bots and Blank Terminal in a search. */
export function customChatSections({
  baseSections,
  openedOn,
  customChoices,
  search,
  expanded,
  onToggle,
  onClose,
  t
}: {
  baseSections: readonly Section[]
  /** The agent in use when the menu opened, so a later pick never moves these rows. */
  openedOn: TuiAgent | null | undefined
  customChoices: readonly AgentPickerChoice[]
  search: string
  expanded: ReadonlySet<string>
  onToggle: (group: string, firstNew?: string) => void
  onClose: () => void
  t: Translate
}): Section[] {
  const query = search.trim().toLowerCase()
  const sections: Section[] = []
  let listed = 0
  for (const choice of customChoices) {
    const chat = choice.customChat
    // Search results have no rail.
    const jumps = query ? undefined : [{ key: choice.id, label: choice.label, icon: [choice] }]
    if (!chat) {
      if (query && !choiceMatches(choice, search)) {
        continue
      }
      sections.push({
        key: choice.id,
        jumps,
        rows: [
          {
            key: choice.id,
            icon: choice.icon,
            label: choice.label,
            detail: choice.searchDetail,
            current: choice.checked,
            onSelect: () => {
              choice.onSelect()
              onClose()
            }
          }
        ]
      })
      listed += 1
      continue
    }
    const agentMatch = !query || choiceMatches(choice, search)
    const defaultPicked = Boolean(choice.checked && !chat.model)
    const offersDefault =
      agentMatch && (defaultPicked || !chat.models.some((model) => model.isDefault))
    const modelText = (model: AgentPickerModel): string =>
      `${model.label} ${model.id} ${choice.label} ${chat.agent} ${model.description ?? ''}`
    const open = expanded.has(choice.id)
    const { top, more } = query
      ? {
          top: (agentMatch
            ? chat.models
            : chat.models.filter((model) => customChatFoldedWordsMatch(modelText(model), search))
          ).slice(0, Math.max(0, AGENT_PICKER_SEARCH_LIMIT - listed - (offersDefault ? 1 : 0))),
          more: []
        }
      : splitAgentPickerGroupModels(chat.models, choice.checked ? chat.model : undefined)
    const modelKey = (model: AgentPickerModel): string => `${choice.id}\u0000${model.id}`
    const rows: Row[] = []
    if (offersDefault) {
      rows.push({
        key: `${choice.id}:default`,
        icon: choice.icon,
        label: t('agentPicker.useAgentDefault', '{{agent}} default', { agent: choice.label }),
        current: defaultPicked,
        disabled: chat.modelDisabled,
        onSelect: () => {
          choice.onSelect()
          onClose()
        }
      })
    }
    for (const model of open ? [...top, ...more] : top) {
      rows.push({
        key: modelKey(model),
        icon: choice.icon,
        label: model.label,
        detail: model.description,
        current: Boolean(choice.checked && chat.model === model.id),
        disabled: chat.modelDisabled,
        onSelect: () => {
          chat.onPick(model)
          onClose()
        }
      })
    }
    if (!open && more.length > 0) {
      rows.push({
        key: `more:${choice.id}`,
        label: t('agentPicker.countMore', '{{count}} more', { count: more.length }),
        toggles: 'closed',
        onSelect: () => onToggle(choice.id, modelKey(more[0]))
      })
    }
    if (rows.length > 0) {
      sections.push({
        key: choice.id,
        title: choice.label,
        rows,
        jumps,
        onFold: open && more.length > 0 ? () => onToggle(choice.id) : undefined
      })
      listed += rows.length
    }
  }
  const trailing = baseSections.findIndex(({ key }) => TRAILING_SECTIONS.has(key))
  const end = trailing === -1 ? baseSections.length : trailing
  const held = baseSections.findIndex((section) =>
    section.jumps?.some((jump) => jump.icon === openedOn)
  )
  const at = query ? end : Math.min(Math.max(0, held) + 1, end)
  return baseSections.toSpliced(at, 0, ...sections)
}
