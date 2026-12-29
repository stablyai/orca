import type { AgentSessionOptionChoice } from '../../agent-session/agent-session-wire'
import { structuredModelEfforts } from '../../agent-session/options/model-catalog/structured-agent-session-discovered-model'
import {
  effortSliderLevels,
  isUltracodeEffort,
  joinEffort,
  ULTRACODE_DEFAULT_EFFORT,
  ULTRACODE_EFFORT
} from '../../native-chat/input/session-options/native-chat-effort-levels'
import { agentPickerModels } from './agent-launch-picker-catalog'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'

/** What Ultracode a search can offer for one model: on its own, or with a level the query names. */
export type SearchedUltracode = {
  alone: AgentSessionOptionChoice
  /** Undefined where Ultracode replaces the level. */
  at: (level: AgentSessionOptionChoice) => AgentSessionOptionChoice | undefined
}

/** A model's own levels; a running model's row can list its Ultracode values among them. */
export const searchedLevels = (model: AgentPickerModel): AgentSessionOptionChoice[] =>
  model.efforts.some(({ value }) => isUltracodeEffort(value))
    ? model.efforts.filter(({ value }) => !isUltracodeEffort(value))
    : model.efforts

/** The words a query can name an effort by; an Ultracode value is stored text, never a word. */
export const searchedEffortText = ({ value, label }: AgentSessionOptionChoice): string =>
  isUltracodeEffort(value) ? label : `${value} ${label}`

/** Ultracode is chat-only, so an entry that cannot open a chat offers none. */
export function searchedUltracode(
  entry: AgentPickerEntry,
  /** The entry's chat models, when the caller already holds them. */
  models?: readonly AgentPickerModel[]
): Map<string, SearchedUltracode> {
  const found = new Map<string, SearchedUltracode>()
  if (entry.textGeneration || !entry.surfaces.includes('chat')) {
    return found
  }
  for (const model of models ?? agentPickerModels(entry, 'chat')) {
    const efforts = structuredModelEfforts(model)
    // Most listings have none, and a wide one is thousands of models.
    if (!efforts.some(({ value }) => value === ULTRACODE_EFFORT)) {
      continue
    }
    const { ultracode, ultracodeKeepsLevel } = effortSliderLevels(efforts)
    if (!ultracode) {
      continue
    }
    // Kept per level: search caches each choice's words by identity.
    const byLevel = new Map<string, AgentSessionOptionChoice>()
    for (const { value: level, label } of ultracodeKeepsLevel ? searchedLevels(model) : []) {
      const value = joinEffort(level, true)
      if (value) {
        byLevel.set(level, { value, label: `${label} ${ultracode.label}` })
      }
    }
    found.set(model.id, {
      alone: ultracodeKeepsLevel
        ? { value: ULTRACODE_DEFAULT_EFFORT, label: ultracode.label }
        : ultracode,
      at: (level) => byLevel.get(level.value)
    })
  }
  return found
}
