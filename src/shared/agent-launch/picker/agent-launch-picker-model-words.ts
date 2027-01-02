import { agentPickerModels } from './agent-launch-picker-catalog'
import {
  agentPickerSearchTokens,
  pickerMatchTarget,
  type PickerMatchTarget
} from './agent-launch-picker-match'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'

export type PickerEffort = AgentPickerModel['efforts'][number]

// Why: entries are kept between keystrokes, so each catalog is projected once rather than per keystroke.
const projectedModels = new WeakMap<AgentPickerEntry, AgentPickerModel[]>()
export const pickerModels = (entry: AgentPickerEntry): AgentPickerModel[] => {
  let models = projectedModels.get(entry)
  if (!models) {
    models = agentPickerModels(entry)
    projectedModels.set(entry, models)
  }
  return models
}

// Why: projected models are kept per entry, so each model is normalized once rather than per keystroke.
export type ModelTokens = { words: string[]; versions: string[] }
const normalizedModels = new WeakMap<AgentPickerModel, ModelTokens>()
const matchTargets = new WeakMap<AgentPickerModel, PickerMatchTarget>()
const lowerIds = new WeakMap<AgentPickerModel, string>()

const CHAR_0 = 48
const CHAR_9 = 57
const CHAR_A = 97
const CHAR_Z = 122

// Versions glued to a letter, such as the 3.2 in `k3.2`.
const versionTokens = (words: readonly string[]): string[] => {
  const versions = new Set<string>()
  for (const word of words) {
    for (let i = 1; i < word.length; i += 1) {
      const prev = word.charCodeAt(i - 1)
      const curr = word.charCodeAt(i)
      if (prev >= CHAR_A && prev <= CHAR_Z && curr >= CHAR_0 && curr <= CHAR_9) {
        versions.add(word.slice(i))
      }
    }
  }
  return [...versions]
}

export const modelTokens = (model: AgentPickerModel): ModelTokens => {
  let normalized = normalizedModels.get(model)
  if (!normalized) {
    const words = agentPickerSearchTokens([model.id, model.label].join(' '))
    normalized = { words, versions: versionTokens(words) }
    normalizedModels.set(model, normalized)
  }
  return normalized
}

export const modelTarget = (model: AgentPickerModel): PickerMatchTarget => {
  let target = matchTargets.get(model)
  if (!target) {
    target = pickerMatchTarget(modelTokens(model).words)
    matchTargets.set(model, target)
  }
  return target
}

export const modelIdLower = (model: AgentPickerModel): string => {
  let id = lowerIds.get(model)
  if (id === undefined) {
    id = model.id.toLowerCase()
    lowerIds.set(model, id)
  }
  return id
}

const normalizedEfforts = new WeakMap<PickerEffort, string[]>()
export const effortTokens = (effort: PickerEffort): string[] => {
  let words = normalizedEfforts.get(effort)
  if (!words) {
    words = agentPickerSearchTokens(`${effort.value} ${effort.label}`)
    normalizedEfforts.set(effort, words)
  }
  return words
}

// Why per entry: each catalog's exact words and level words are gathered once, not per keystroke.
export type PickerEntryIndex = { exact: Map<string, number[]>; effortWords: string[] }
const entryIndexes = new WeakMap<AgentPickerEntry, PickerEntryIndex>()
export const entryIndex = (entry: AgentPickerEntry): PickerEntryIndex => {
  let index = entryIndexes.get(entry)
  if (!index) {
    const exact = new Map<string, number[]>()
    const effortWords = new Set<string>()
    pickerModels(entry).forEach((model, at) => {
      for (const word of new Set(modelTokens(model).words)) {
        const models = exact.get(word)
        if (models) {
          models.push(at)
        } else {
          exact.set(word, [at])
        }
      }
      for (const effort of model.efforts) {
        effortTokens(effort).forEach((word) => effortWords.add(word))
      }
    })
    index = { exact, effortWords: [...effortWords] }
    entryIndexes.set(entry, index)
  }
  return index
}
