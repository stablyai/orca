// The phone's saved pins, through the real store: what a failed or late read and write may change.
import { beforeEach, expect, it, vi } from 'vitest'
import type * as HomeBotPins from './home-bot-pins'

const storage = vi.hoisted(() => ({
  value: null as string | null,
  failReads: 0,
  writes: [] as ('ok' | 'fail')[]
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => {
      if (storage.failReads > 0) {
        storage.failReads -= 1
        throw new Error('read')
      }
      return storage.value
    },
    setItem: async (_key: string, value: string) => {
      if (storage.writes.shift() === 'fail') {
        throw new Error('write')
      }
      storage.value = value
    }
  }
}))

const NONE = new Map<string, string>()
const A = 'mac\nlocal\nbot:a'
const B = 'mac\nlocal\nbot:b'
const C = 'mac\nlocal\nbot:c'
const ABC = [A, B, C]

let store: typeof HomeBotPins
const names = (keys: readonly string[]) => keys.map((key) => key.slice(key.lastIndexOf(':') + 1))
const shown = () => names(store.readHomeBotPins().keys).join('')
const disk = () => names(JSON.parse(storage.value ?? '{"keys":[]}').keys).join('')
const pin = (key: string, opens = false, at?: number) =>
  store.editHomeBotPins(NONE, (pins) => store.withPin(pins, key, opens, at))
const unpin = (key: string) =>
  store.editHomeBotPins(NONE, (pins) => ({
    ...pins,
    keys: pins.keys.filter((other) => other !== key)
  }))
const move = (key: string, by: number, listed: readonly string[] = ABC) =>
  store.editHomeBotPins(NONE, (pins) => store.withPinMoved(pins, key, by, listed))

async function start(keys: readonly string[], folded = false) {
  storage.value = JSON.stringify({ keys, folded })
  store.seedHomeBotPins(Promise.resolve(storage.value))
  await Promise.resolve()
}

beforeEach(async () => {
  Object.assign(storage, { value: null, failReads: 0, writes: [] })
  vi.resetModules()
  store = await import('./home-bot-pins')
})

it('goes back to the last saved order however many quick moves fail', async () => {
  await start(ABC)
  storage.writes = ['fail', 'fail']
  const both = [move(C, -1), move(C, -1)]
  expect(shown()).toBe('cab')
  expect(await Promise.all(both)).toEqual([false, false])
  expect([shown(), disk()]).toEqual(['abc', 'abc'])

  storage.writes = ['ok', 'fail']
  await Promise.all([move(C, -1), move(C, -1)])
  expect([shown(), disk()]).toEqual(['acb', 'acb'])
})

it('never saves a failed change along with a later one', async () => {
  await start([A, B])
  storage.writes = ['fail', 'ok']
  expect(await Promise.all([pin(C), move(B, -1)])).toEqual([false, true])
  expect([shown(), disk()]).toEqual(['ba', 'ba'])

  storage.writes = ['fail', 'ok']
  await Promise.all([move(A, -1), store.editHomeBotPins(NONE, (p) => ({ ...p, folded: true }))])
  expect([shown(), disk(), store.readHomeBotPins().folded]).toEqual(['ba', 'ba', true])
})

it('undoes one change and keeps the moves made since', async () => {
  await start(ABC)
  await unpin(A)
  await move(C, -1)
  await pin(A, false, 0)
  expect([shown(), disk()]).toEqual(['acb', 'acb'])
  await pin(A)
  expect(shown()).toBe('acb')
})

it('reads again before it edits a list it could not read, and refuses to guess', async () => {
  storage.value = JSON.stringify({ keys: ABC, folded: false })
  store.seedHomeBotPins(Promise.resolve(undefined))
  storage.failReads = 1
  expect(await unpin(B)).toBe(false)
  expect(disk()).toBe('abc')
  expect(await unpin(B)).toBe(true)
  expect([shown(), disk()]).toEqual(['ac', 'ac'])
})

it('keeps only what it can use from a damaged save', async () => {
  storage.value = JSON.stringify({ keys: [A, 7, null, A, B], folded: 'yes' })
  store.seedHomeBotPins(Promise.resolve(storage.value))
  await Promise.resolve()
  expect(store.readHomeBotPins()).toEqual({ keys: [A, B], folded: false })
})

it('keeps a pin across routes, and in its first place once its computer is known', async () => {
  const direct = 'server\nlocal\nbot:a'
  const relayed = 'install:s\nbot:a'
  const computers = new Map([
    ['server\nlocal', 'install:s'],
    ['mac\nruntime:x', 'install:s']
  ])
  const saved = [direct, B, relayed]
  for (const listed of [direct, relayed]) {
    const places = store.homeBotPlaces(saved, [B, listed], computers)
    expect([...places]).toEqual([
      [listed, { position: 1, count: 2 }],
      [B, { position: 2, count: 2 }]
    ])
  }
  await start(saved)
  await store.editHomeBotPins(computers, (pins) => pins)
  expect(JSON.parse(storage.value!).keys).toEqual([relayed, B])
})

it('moves past pins that are not listed without moving them', async () => {
  await start([A, 'gone\nlocal\nbot:x', B, C])
  await move(C, -1)
  expect(disk()).toBe('axcb')
  await move(A, -1)
  expect(disk()).toBe('axcb')
})

it('opens the fold for the first pin that shows, and no later one', async () => {
  await start(['gone\nlocal\nbot:x'], true)
  await pin(A, true)
  expect(store.readHomeBotPins().folded).toBe(false)
  await store.editHomeBotPins(NONE, (pins) => ({ ...pins, folded: true }))
  await pin(B)
  expect(store.readHomeBotPins()).toMatchObject({ folded: true })
  expect(disk()).toBe('xab')
})
