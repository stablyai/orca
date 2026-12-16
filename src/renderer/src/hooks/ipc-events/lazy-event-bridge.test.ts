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

it('retries a failed import on the next event and still delivers the earlier events first', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { load, loads } = deferredLoads()
  const bridge = createLazyEventBridge(load)
  const seen: string[] = []
  const onEvent = bridge.bind((handlers, value: string) => handlers.record(value))

  onEvent('one')
  loads[0]!.reject(new Error('chunk failed'))
  await flush()
  expect(seen).toEqual([])

  onEvent('two')
  expect(load).toHaveBeenCalledTimes(2)
  loads[1]!.resolve({ record: (entry) => seen.push(entry) })
  await flush()
  expect(seen).toEqual(['one', 'two'])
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
