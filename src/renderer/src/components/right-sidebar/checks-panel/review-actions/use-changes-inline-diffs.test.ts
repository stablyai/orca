import { afterEach, expect, it, vi } from 'vitest'
import { createNearViewLoads } from './use-changes-inline-diffs'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('counts reads a push left running toward the three, and drops the ones it left queued', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  const loads = createNearViewLoads()
  const started: string[] = []
  const finish = new Map<string, () => void>()
  const add = (name: string) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a Map key; the stubbed observer never reads it.
    const element = {} as HTMLElement
    const read = loads.add(element, null, () => {
      started.push(name)
      return new Promise((resolve) => finish.set(name, resolve))
    })
    read.request()
    return read
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  const beforePush = ['old-1', 'old-2', 'old-3', 'old-4'].map(add)
  await settle()
  beforePush.forEach((read) => read.stop())
  add('new-1')
  add('new-2')
  await settle()
  expect(started).toEqual(['old-1', 'old-2', 'old-3'])

  finish.get('old-1')?.()
  await settle()
  expect(started).toEqual(['old-1', 'old-2', 'old-3', 'new-1'])
})
