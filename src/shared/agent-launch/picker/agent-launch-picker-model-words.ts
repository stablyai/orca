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
const normalizedModels = new WeakMap<AgentPickerModel, string[]>()
const matchTargets = new WeakMap<AgentPickerModel, PickerMatchTarget>()
const lowerIds = new WeakMap<AgentPickerModel, string>()

export const modelTokens = (model: AgentPickerModel): string[] => {
  let words = normalizedModels.get(model)
  if (!words) {
    words = agentPickerSearchTokens([model.id, model.label].join(' '))
    normalizedModels.set(model, words)
  }
  return words
}

export const modelTarget = (model: AgentPickerModel): PickerMatchTarget => {
  let target = matchTargets.get(model)
  if (!target) {
    target = pickerMatchTarget(modelTokens(model))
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
      for (const word of new Set(modelTokens(model))) {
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
