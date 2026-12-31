import type { Translate } from '@/i18n/use-translate'
import type {
  AgentModelPickerRow as Row,
  AgentModelPickerSectionContent as Section
} from './AgentModelPickerSection'
import { choiceMatches, type AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentPickerModel } from '#shared/agent-launch/picker/agent-launch-picker'

/** Custom ACP chat choices have no launch-profile entries, so they are split from other choices. */
export function splitCustomChatChoices(choices: readonly AgentPickerChoice[]): {
  customChoices: readonly AgentPickerChoice[]
  plainChoices: readonly AgentPickerChoice[]
} {
  const customChoices = choices.filter(
    (choice) => choice.customChat !== undefined || choice.id.startsWith('custom:')
  )
  return {
    customChoices,
    plainChoices: choices.filter((choice) => !customChoices.includes(choice))
  }
}

/** Model rows for custom ACP chat choices, placed near the top of the home list and at search end. */
export function customChatSections(
  baseSections: readonly Section[],
  customChoices: readonly AgentPickerChoice[],
  searching: boolean,
  search: string | null,
  onClose: () => void,
  t: Translate
): Section[] {
  const query = search?.trim().toLowerCase()
  const words = query ? query.split(/\s+/) : []
  const sections: Section[] = []
  for (const choice of customChoices) {
    const chat = choice.customChat
    if (!chat) {
      if (search && !choiceMatches(choice, search)) {
        continue
      }
      sections.push({
        key: choice.id,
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
      continue
    }
    const agentMatch = !search || choiceMatches(choice, search)
    const modelText = (model: AgentPickerModel): string =>
      `${model.label} ${model.id} ${choice.label} ${chat.agent} ${model.description ?? ''}`.toLowerCase()
    const models = agentMatch
      ? chat.models
      : chat.models.filter((model) => words.every((word) => modelText(model).includes(word)))
    if (!agentMatch && models.length === 0) {
      continue
    }
    const rows: Row[] = []
    if (agentMatch) {
      rows.push({
        key: `${choice.id}:default`,
        icon: choice.icon,
        label: t('agentPicker.useAgentDefault', '{{agent}} default', { agent: choice.label }),
        current: Boolean(choice.checked && !chat.model),
        disabled: chat.modelDisabled,
        onSelect: () => {
          choice.onSelect()
          onClose()
        }
      })
    }
    for (const model of models) {
      rows.push({
        key: `${choice.id}\u0000${model.id}`,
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
    if (rows.length > 0) {
      sections.push({ key: choice.id, title: choice.label, rows })
    }
  }
  if (searching) {
    return [...baseSections, ...sections]
  }
  return baseSections.length > 0
    ? [...baseSections.slice(0, 1), ...sections, ...baseSections.slice(1)]
    : sections
}
