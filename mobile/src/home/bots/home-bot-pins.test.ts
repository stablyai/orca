// The phone's saved pins, through the real store: what a failed or late read and write may change.
import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as TransientToastModule from '../../components/feedback/TransientToast'
import type { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import type * as HomeBotPins from './home-bot-pins'
import type { HomeBotRow } from './home-bot-rows'
import type * as UseHomeBotPins from './use-home-bot-pins'

type Storage = {
  value: string | null
  failReads: number
  writes: ('ok' | 'fail')[]
  hold: Promise<void> | null
}
const storage = vi.hoisted((): Storage => ({ value: null, failReads: 0, writes: [], hold: null }))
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
      await storage.hold
      if (storage.writes.shift() === 'fail') {
        throw new Error('write')
      }
      storage.value = value
    }
  }
}))

type Sheet = ComponentProps<typeof ActionSheetModal>
type Toast = ComponentProps<typeof TransientToastModule.TransientToast>
const drawn = vi.hoisted((): { sheet?: Sheet; toast?: Toast } => ({}))
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: () => {} },
  AppState: {},
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('lucide-react-native', () => ({ ArrowDown: '', ArrowUp: '', Pin: '', PinOff: '' }))
vi.mock('../../components/motion/page-motion', () => ({}))
vi.mock('../../components/motion/css-transition', () => ({}))
vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: (props: Sheet) => {
    drawn.sheet = props
    return null
  }
}))
vi.mock('../../components/feedback/TransientToast', async (importOriginal) => ({
  ...(await importOriginal<typeof TransientToastModule>()),
  TransientToast: (props: Toast) => {
    drawn.toast = props
    return null
  }
}))
vi.mock('./MobileHomeBotFace', () => ({ botFaceState: () => 'idle' }))
vi.mock('../../i18n/use-mobile-translation', () => {
  const t = (_key: string, text: string, values: Record<string, unknown> = {}) =>
    text.replace(/{{(\w+)}}/g, (_match, name: string) => String(values[name]))
  return { useMobileTranslation: () => t }
})

const NONE = new Map<string, string>()
const A = 'mac\nlocal\nbot:a'
const B = 'mac\nlocal\nbot:b'
const C = 'mac\nlocal\nbot:c'
const ABC = [A, B, C]

let store: typeof HomeBotPins
const names = (keys: readonly string[]) => keys.map((key) => key.slice(key.lastIndexOf(':') + 1))
const shown = () => names(store.readHomeBotPins().keys).join('')
const disk = () => names(JSON.parse(storage.value ?? '{"keys":[]}').keys).join('')
const pin = (key: string, at?: number) =>
  store.editHomeBotPins(NONE, (pins) => store.withPin(pins, key, new Set(ABC), at))
const unpin = (key: string) =>
  store.editHomeBotPins(NONE, (pins) => ({
    ...pins,
    keys: pins.keys.filter((other) => other !== key)
  }))
const move = (key: string, by: number) =>
  store.editHomeBotPins(NONE, (pins) => store.withPinMoved(pins, key, by, new Set(ABC)))

function holdWrites(...writes: ('ok' | 'fail')[]): () => void {
  let release = () => {}
  storage.hold = new Promise((done) => (release = done))
  storage.writes = writes
  return release
}

async function start(keys: readonly string[], folded = false) {
  storage.value = JSON.stringify({ keys, folded })
  store.seedHomeBotPins(Promise.resolve(storage.value))
  await Promise.resolve()
}

beforeEach(async () => {
  Object.assign(storage, { value: null, failReads: 0, writes: [], hold: null })
  vi.resetModules()
  store = await import('./home-bot-pins')
})

it('goes back to the last saved order however many quick moves fail', async () => {
  await start(ABC)
  storage.writes = ['fail', 'fail']
  const both = [move(C, -1), move(C, -1)]
  expect(shown()).toBe('cab')
  expect(await Promise.all(both)).toEqual([null, null])
  expect([shown(), disk()]).toEqual(['abc', 'abc'])

  storage.writes = ['ok', 'fail']
  await Promise.all([move(C, -1), move(C, -1)])
  expect([shown(), disk()]).toEqual(['acb', 'acb'])
})

it('never saves a failed change along with a later one', async () => {
  await start([A, B])
  storage.writes = ['fail', 'ok']
  expect(await Promise.all([pin(C), move(B, -1)])).toEqual([null, [A, B]])
  expect([shown(), disk()]).toEqual(['ba', 'ba'])

  storage.writes = ['fail', 'ok']
  await Promise.all([move(A, -1), store.editHomeBotPins(NONE, (p) => ({ ...p, folded: true }))])
  expect([shown(), disk(), store.readHomeBotPins().folded]).toEqual(['ba', 'ba', true])
})

it('undoes one change and keeps the moves made since', async () => {
  await start(ABC)
  await unpin(A)
  await move(C, -1)
  await pin(A, 0)
  expect([shown(), disk()]).toEqual(['acb', 'acb'])
  await pin(A)
  expect(shown()).toBe('acb')
})

it('reads again before it edits a list it could not read, and refuses to guess', async () => {
  storage.value = JSON.stringify({ keys: ABC, folded: false })
  store.seedHomeBotPins(Promise.resolve(undefined))
  storage.failReads = 1
  expect(await unpin(B)).toBeNull()
  expect(disk()).toBe('abc')
  expect(await unpin(B)).toEqual(ABC)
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
  await pin(A)
  expect(store.readHomeBotPins().folded).toBe(false)
  await store.editHomeBotPins(NONE, (pins) => ({ ...pins, folded: true }))
  await pin(B)
  expect(store.readHomeBotPins()).toMatchObject({ folded: true })
  expect(disk()).toBe('xab')
})

it.each([
  { writes: ['ok'], folds: false, order: 'acb' },
  { writes: ['ok', 'ok'], folds: true, order: 'acb' },
  { writes: ['fail', 'ok'], folds: true, order: 'abc' }
] as const)('shows one key list per order while a move saves: %j', async (held) => {
  await start(ABC)
  const release = holdWrites(...held.writes)
  const moved = move(C, -1)
  const preview = store.readHomeBotPins()
  expect(shown()).toBe('acb')
  if (held.folds) {
    store.foldHomeBotPins(true)
    expect(store.readHomeBotPins()).toEqual({ keys: preview.keys, folded: true })
    expect(store.readHomeBotPins().keys).toBe(preview.keys)
  }
  release()
  await moved
  await vi.waitFor(() => expect(JSON.parse(storage.value!).folded).toBe(held.folds))
  expect([shown(), disk()]).toEqual([held.order, held.order])
  expect(store.readHomeBotPins().keys === preview.keys).toBe(held.order === 'acb')
})

// The hook below runs with the real store and message timers; only what it draws is captured.
let pins: ReturnType<typeof UseHomeBotPins.useHomeBotPins>
let renderer: ReactTestRenderer | undefined
const sheet = () => drawn.sheet!
const toast = () => drawn.toast!
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done))))
const press = async (run: () => void) => {
  act(run)
  await settle()
}
const choose = (id: string) =>
  sheet()
    .actions.find((action) => action.id === id)!
    .onPress()

function botRow(key: string): HomeBotRow {
  const id = key.slice(-1)
  return {
    kind: 'bot',
    key,
    placeKey: 'mac\nlocal',
    computerKey: 'mac\nlocal',
    pairedHostId: 'mac',
    executionHost: 'local',
    hostLabel: 'Mac',
    title: id,
    preview: '',
    age: null,
    unread: false,
    needsYou: 0,
    activityAt: 0,
    bot: {
      id,
      name: id,
      folder: id,
      folderWorkspaceId: `fw-${id}`,
      avatar: null,
      paused: false,
      agent: 'claude',
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null
    },
    dot: null,
    line: null,
    asking: false
  }
}

async function mount() {
  const { useHomeBotPins } = await import('./use-home-bot-pins')
  const rows = ABC.map(botRow)
  const source = { routes: [], rows: [], hostNames: new Map() }
  function Harness() {
    pins = useHomeBotPins(rows, source, 0)
    return pins.overlay
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

it('offers no Undo for a pin that storage already had when the first read failed', async () => {
  storage.value = JSON.stringify({ keys: [A, B], folded: false })
  store.seedHomeBotPins(Promise.resolve(undefined))
  await mount()
  await press(() => pins.onPin.run(A, 'pin'))
  expect(toast()).toMatchObject({ message: 'Pinned a', action: null })
  expect(disk()).toBe('ab')
})

it('undoes an unpin to its saved place, not one that a failed move only showed', async () => {
  await start(ABC)
  await mount()
  const release = holdWrites('fail', 'ok', 'ok')
  act(() => pins.onPin.run(C, 'up'))
  expect(shown()).toBe('acb')
  act(() => pins.onPin.run(C, 'unpin'))
  await press(release)
  expect(disk()).toBe('ab')
  await press(() => toast().action!.onPress())
  expect(disk()).toBe('abc')
})

it('drops a failure as soon as that pin saves, in the sheet and after it closes', async () => {
  await start(ABC)
  await mount()
  await press(() => pins.onPin.open(C))
  storage.writes = ['fail']
  await press(() => choose('up'))
  expect(sheet().message).toBe('Couldn’t save pins')
  await press(() => choose('up'))
  expect(sheet().message).toBe('Pinned, 2 of 3')
  await press(() => sheet().onClose())
  expect(toast().message).toBeNull()
})

it('shows a late failure only for its own pin, and a late success does not hide it', async () => {
  await start(ABC)
  await mount()
  const release = holdWrites('fail', 'ok')
  act(() => pins.onPin.open(C))
  act(() => choose('up'))
  act(() => sheet().onClose())
  act(() => pins.onPin.open(B))
  act(() => choose('up'))
  await press(release)
  expect(disk()).toBe('bac')
  expect(sheet()).toMatchObject({ visible: true, message: 'Pinned, 1 of 3' })
  await press(() => sheet().onClose())
  await press(() => pins.onPin.open(C))
  expect(sheet().message).toBe('Couldn’t save pins')
})

it('keeps the choices a closing sheet had', async () => {
  await mount()
  await press(() => pins.onPin.open(A))
  await press(() => {
    choose('pin')
    sheet().onClose()
  })
  expect(sheet()).toMatchObject({ visible: false, actions: [{ id: 'pin' }] })
  await press(() => pins.onPin.open(A))
  expect(sheet().actions.map((action) => action.id)).toEqual(['unpin'])
})

it('goes back to the saved fold when saving fails, and says so once any Undo is done', async () => {
  await start(ABC, true)
  await mount()
  vi.useFakeTimers()
  const pass = (ms: number, run = () => {}) =>
    act(async () => {
      run()
      await vi.advanceTimersByTimeAsync(ms)
    })
  const failed = { message: 'Couldn’t save pins', action: null }
  storage.writes = ['fail']
  await pass(0, () => pins.onFoldPins(false))
  expect(pins.pinsFolded).toBe(true)
  expect(toast()).toMatchObject(failed)

  await pass(3_000)
  storage.writes = ['ok', 'fail']
  await pass(0, () => pins.onPin.run(C, 'unpin'))
  await pass(0, () => pins.onFoldPins(false))
  expect(pins.pinsFolded).toBe(true)
  expect(toast()).toMatchObject({ message: 'Unpinned c', action: { label: 'Undo' } })
  await pass(5_000)
  expect(toast()).toMatchObject(failed)
  expect(JSON.parse(storage.value!)).toEqual({ keys: [A, B], folded: true })
})
