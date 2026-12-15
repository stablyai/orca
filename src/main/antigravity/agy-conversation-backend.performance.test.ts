import { expect, it, vi } from 'vitest'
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
  const rawEfforts = EFFORTS.map((value) => ({ value, name: value }))

  const optionsProxy = countElementReads(rawOptions)
  const availableProxy = countElementReads(rawAvailable)
  const effortProxy = countElementReads(rawEfforts)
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
        options: effortProxy.array
      }
    ]
  }
  const cursor = '{"v":1,"auth":"agy-login","model":"family-0-high","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, response)).toBe(false)
  const afterMovedOptions = optionsProxy.reads()
  const afterMovedAvailable = availableProxy.reads()
  const afterMovedEfforts = effortProxy.reads()

  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(cursor, response)).toBe('family-0-high')
  const concreteReused =
    optionsProxy.reads() === afterMovedOptions &&
    availableProxy.reads() === afterMovedAvailable &&
    effortProxy.reads() === afterMovedEfforts

  // Active bare selector caches its startup concrete lookup across both resume guards too.
  const bareCursor = '{"v":1,"auth":"agy-login","model":"family-0","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareCursor, response)).toBe(false)
  const afterBareMovedOptions = optionsProxy.reads()
  const afterBareMovedAvailable = availableProxy.reads()
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(bareCursor, response)).toBe('family-0-high')
  const bareReused =
    optionsProxy.reads() === afterBareMovedOptions &&
    availableProxy.reads() === afterBareMovedAvailable

  return {
    optionReads: afterMovedOptions,
    availableReads: afterMovedAvailable,
    effortReads: afterMovedEfforts,
    reusedOnSecondCall: concreteReused && bareReused
  }
}

function measureSparseDisjoint(size: number) {
  const optionsProxy = countElementReads(
    Array.from({ length: size }, (_, i) => ({ value: `cfg-${i}`, name: `Cfg ${i}` }))
  )
  const availableProxy = countElementReads(
    Array.from({ length: size }, (_, i) => ({
      modelId: `other-${i}-custom-${i}`,
      name: `Other ${i}`
    }))
  )
  const effortProxy = countElementReads(
    Array.from({ length: size }, (_, i) => ({ value: `effort-${i}`, name: `Effort ${i}` }))
  )
  const response = {
    models: { currentModelId: 'other-0-custom-0', availableModels: availableProxy.array },
    configOptions: [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: 'cfg-0',
        options: optionsProxy.array
      },
      {
        id: 'thought_level',
        category: 'thought_level' as const,
        name: 'Thought Level',
        type: 'select' as const,
        currentValue: 'effort-0',
        options: effortProxy.array
      }
    ]
  }
  const cursor = '{"v":1,"auth":"agy-login","model":"cfg-0","mcp":[]}'
  let moved: boolean | undefined
  let offered: string | undefined
  let setLookups = 0
  const setHasSpy = vi.spyOn(Set.prototype, 'has')
  try {
    moved = AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, response)
    offered = AGY_CONVERSATION_BACKEND.offeredResumeModel?.(cursor, response)
    setLookups = setHasSpy.mock.calls.length
  } finally {
    setHasSpy.mockRestore()
  }
  expect(moved).toBe(false)
  expect(offered).toBe('cfg-0')
  return {
    optionReads: optionsProxy.reads(),
    availableReads: availableProxy.reads(),
    effortReads: effortProxy.reads(),
    setLookups
  }
}

// Guards PR #69565: Antigravity resumeModelInventory must stay linear in M, A, and E without M * E cross-product or duplicate rebuilds.
it('scales linearly with models, availableModels, and live efforts while reusing inventory across resume checks', () => {
  vi.useFakeTimers()
  try {
    const small = measureResumeReads(20)
    const large = measureResumeReads(200)

    expect(small.reusedOnSecondCall).toBe(true)
    expect(large.reusedOnSecondCall).toBe(true)

    expect(small.optionReads).toBeLessThanOrEqual(20 * 2)
    expect(large.optionReads).toBeLessThanOrEqual(200 * 2)
    expect(large.optionReads / small.optionReads).toBeLessThanOrEqual(11)

    expect(small.availableReads).toBeLessThanOrEqual(20 * EFFORTS.length * 4)
    expect(large.availableReads).toBeLessThanOrEqual(200 * EFFORTS.length * 4)
    expect(large.availableReads / small.availableReads).toBeLessThanOrEqual(11)

    expect(small.effortReads).toBeLessThanOrEqual(EFFORTS.length * 2)
    expect(large.effortReads).toBeLessThanOrEqual(EFFORTS.length * 2)

    // Independently growing M = A = E = 20 vs 200 stays linear in both reads and Set.has lookups (no M * E cross-product).
    const sparseSmall = measureSparseDisjoint(20)
    const sparseLarge = measureSparseDisjoint(200)
    expect(sparseLarge.optionReads).toBeLessThanOrEqual(200 * 2)
    expect(sparseLarge.availableReads).toBeLessThanOrEqual(200 * 4)
    expect(sparseLarge.effortReads).toBeLessThanOrEqual(200 * 2)
    expect(sparseLarge.effortReads / sparseSmall.effortReads).toBeLessThanOrEqual(11)
    expect(sparseLarge.setLookups).toBeLessThanOrEqual(200 * 25)
    expect(sparseLarge.setLookups / sparseSmall.setLookups).toBeLessThanOrEqual(11)
  } finally {
    vi.useRealTimers()
  }
})
