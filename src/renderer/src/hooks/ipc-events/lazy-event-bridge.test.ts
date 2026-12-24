import { afterEach, expect, it, vi } from 'vitest'
import { createLazyEventBridge } from './lazy-event-bridge'

type Handlers = { readonly record: (entry: string) => void }

function deferredLoads() {
  const loads: { resolve: (module: Handlers) => void; reject: (error: Error) => void }[] = []
  const load = vi.fn(
    () =>
      new Promise<Handlers>((resolve, reject) => {
        loads.push({ resolve, reject })
      })
  )
  return { load, loads }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  vi.restoreAllMocks()
})

it('delivers events from every bound handler in arrival order, once, across the import', async () => {
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const module: Handlers = { record: (entry) => seen.push(entry) }
  const onA = bridge.bind((handlers, value: number) => handlers.record(`a${value}`))
  const onB = bridge.bind((handlers, value: string) => handlers.record(`b${value}`))

  onA(1)
  onB('x')
  onA(2)
  expect(load).toHaveBeenCalledTimes(1)
  expect(seen).toEqual([])

  loads[0]!.resolve(module)
  await flush()
  expect(seen).toEqual(['a1', 'bx', 'a2'])

  // Loaded and drained: later events run synchronously with no second import.
  onB('y')
  expect(seen).toEqual(['a1', 'bx', 'a2', 'by'])
  expect(load).toHaveBeenCalledTimes(1)
})

it('keeps order when a queued handler re-enters the bridge while draining', async () => {
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => {
    handlers.record(value)
    if (value === 'first') {
      onEvent('reentrant')
    }
  })

  onEvent('first')
  onEvent('second')
  loads[0]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()
  expect(seen).toEqual(['first', 'second', 'reentrant'])
})

it('drops queued and late events once disposed, even if the import resolves afterwards', async () => {
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => handlers.record(value))

  onEvent('queued')
  bridge.dispose()
  onEvent('late')
  loads[0]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()
  onEvent('after-load')

  expect(seen).toEqual([])
  expect(load).toHaveBeenCalledTimes(1)
})

it('drops the failed batch after chunk retries, then a later event loads afresh', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const seen: string[] = []
  let failuresLeft = 3
  const load = vi.fn(async (): Promise<Handlers> => {
    if (failuresLeft > 0) {
      failuresLeft -= 1
      throw new Error('chunk failed')
    }
    return { record: (entry) => seen.push(entry) }
  })
  const bridge = createLazyEventBridge(load)
  const onEvent = bridge.bind((handlers, value: string) => handlers.record(value))

  onEvent('stale')
  await vi.advanceTimersByTimeAsync(1_000)
  // The shared chunk recovery retried before giving up on this batch.
  expect(load).toHaveBeenCalledTimes(3)

  onEvent('fresh')
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(4)
  expect(seen).toEqual(['fresh'])
  vi.useRealTimers()
})

it('runs a consumed one-shot even when the bridge is disposed before the import resolves', async () => {
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => handlers.record(value))

  onEvent('queued')
  bridge.dispose()
  bridge.runConsumed((handlers) => handlers.record('consumed'))
  loads[0]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()

  expect(seen).toEqual(['consumed'])
  expect(load).toHaveBeenCalledTimes(1)
})

it('keeps draining after one queued handler throws', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => {
    if (value === 'bad') {
      throw new Error('handler failed')
    }
    handlers.record(value)
  })

  onEvent('bad')
  onEvent('good')
  loads[0]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()
  expect(seen).toEqual(['good'])
})

it('runs a consumed one-shot in arrival order with bound events', async () => {
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => handlers.record(value))

  onEvent('live-1')
  bridge.runConsumed((handlers) => handlers.record('consumed'))
  onEvent('live-2')
  loads[0]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()

  expect(seen).toEqual(['live-1', 'consumed', 'live-2'])
})

it('reports each dropped request once when the module cannot load, but not a preload or a disposed event', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const load = vi.fn(async (): Promise<Handlers> => {
    throw new Error('chunk failed')
  })
  const bridge = createLazyEventBridge(load)
  const dropped: string[] = []
  const onEvent = bridge.bind(
    (handlers, value: string) => handlers.record(value),
    (value) => dropped.push(value)
  )

  const preloaded = bridge.preload()
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(preloaded).resolves.toBe(false)
  expect(dropped).toEqual([])

  onEvent('live')
  bridge.runConsumed(
    (handlers) => handlers.record('consumed'),
    () => dropped.push('consumed')
  )
  await vi.advanceTimersByTimeAsync(1_000)
  expect(dropped).toEqual(['live', 'consumed'])

  onEvent('disposed')
  bridge.runConsumed(
    (handlers) => handlers.record('kept'),
    () => dropped.push('kept')
  )
  bridge.dispose()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(dropped).toEqual(['live', 'consumed', 'kept'])
  vi.useRealTimers()
})
