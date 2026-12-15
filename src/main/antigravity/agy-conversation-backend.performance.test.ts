import { expect, it } from 'vitest'
import { AGY_CONVERSATION_BACKEND } from './agy-conversation-backend'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

function countElementReads<T>(items: T[]): { array: T[]; reads: () => number } {
  let count = 0
  const array = new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        count += 1
      }
      return Reflect.get(target, prop, receiver)
    }
  })
  return { array, reads: () => count }
}

function measureResumeReads(modelCount: number) {
  const rawOptions = Array.from({ length: modelCount }, (_, i) => ({
    value: i % 2 === 0 ? `family-${i}` : `grouped-${i}-·-copilot`,
    name: i % 2 === 0 ? `Family ${i}` : `Grouped ${i} · Copilot`
  }))
  const rawAvailable = Array.from({ length: modelCount }, (_, i) =>
    EFFORTS.map((level) => ({
      modelId: i % 2 === 0 ? `family-${i}-${level}` : `copilot/grouped-${i}:${level}`,
      name:
        i % 2 === 0
          ? `Family ${i} (${level})`
          : `Grouped ${i} · Copilot (${level[0].toUpperCase()}${level.slice(1)})`
    }))
  ).flat()

  const optionsProxy = countElementReads(rawOptions)
  const availableProxy = countElementReads(rawAvailable)
  const response = {
    models: {
      currentModelId: 'family-0-high',
      availableModels: availableProxy.array
    },
    configOptions: [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: 'family-0',
        options: optionsProxy.array
      },
      {
        id: 'thought_level',
        category: 'thought_level' as const,
        name: 'Thought Level',
        type: 'select' as const,
        currentValue: 'high',
        options: EFFORTS.map((value) => ({ value, name: value }))
      }
    ]
  }
  const cursor = '{"v":1,"auth":"agy-login","model":"family-0-high","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, response)).toBe(false)
  const afterMovedOptions = optionsProxy.reads()
  const afterMovedAvailable = availableProxy.reads()

  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(cursor, response)).toBe('family-0-high')
  return {
    optionReads: optionsProxy.reads(),
    availableReads: availableProxy.reads(),
    reusedOnSecondCall:
      optionsProxy.reads() === afterMovedOptions && availableProxy.reads() === afterMovedAvailable
  }
}

it('scales linearly with catalog size and reuses resume inventory across movedAfterResume and offeredResumeModel', () => {
  const small = measureResumeReads(20)
  const large = measureResumeReads(200)

  expect(small.reusedOnSecondCall).toBe(true)
  expect(large.reusedOnSecondCall).toBe(true)

  // Single linear pass over option.options and bounded linear passes over availableModels (no N*E rescan).
  expect(small.optionReads).toBeLessThanOrEqual(20 * 2)
  expect(large.optionReads).toBeLessThanOrEqual(200 * 2)
  expect(large.optionReads / small.optionReads).toBeLessThanOrEqual(11)

  expect(small.availableReads).toBeLessThanOrEqual(20 * EFFORTS.length * 4)
  expect(large.availableReads).toBeLessThanOrEqual(200 * EFFORTS.length * 4)
  expect(large.availableReads / small.availableReads).toBeLessThanOrEqual(11)
})
