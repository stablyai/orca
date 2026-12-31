// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  botFolderHandoffKeys,
  normalizeBotFolderMirror,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import {
  followBotFolderHandoff,
  readBotFolderHandoff,
  receivingBotFolderOrigins,
  shareBotFolderFolds,
  snapshotBotFolderHandoff,
  stopReceivingBotFolds,
  withdrawBotFolderHandoff
} from './bot-folder-handoff'
import {
  foldsBeforeLaterClicks,
  installBotFolderMirror,
  readBotFolders,
  saveFolders,
  toggleBotFolder,
  unfoldBotFolder
} from './bot-folder-storage'
import {
  listBotFolders,
  readFolderLayout,
  rootOrder,
  serializeFolderLayout
} from './bot-sidebar-folders'

afterEach(() => {
  vi.unstubAllGlobals()
  stopReceivingBotFolds()
  snapshotBotFolderHandoff(undefined)
  localStorage.removeItem(BOT_FOLDER_KEY)
})

it.each(['click', 'reveal'])(
  'preserves the departure fold through ordinary saves after a %s until a descendant changes',
  async (action) => {
    vi.stubGlobal('navigator', {
      locks: { request: (_: string, run: () => boolean) => Promise.resolve(run()) }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          { id: 'team', name: 'Team', keys: ['folder:api'], folded: true },
          { id: 'api', name: 'API', keys: ['local/out', 'local/here'] }
        ]
      })
    )
    if (action === 'click') {
      toggleBotFolder(readBotFolders()[0]!)
    } else {
      unfoldBotFolder('local/here', () => true)
    }
    await setImmediate()
    expect(readBotFolders()[0]?.folded).toBe(false)
    const prior = () => foldsBeforeLaterClicks('move:1:0').get('team')
    expect(prior()).toBe(true)
    await saveFolders(({ folders, loose }) => ({
      folders: folders.map((f) =>
        f.id === 'team' ? { ...f, name: 'New team' } : { ...f, keys: f.keys.toReversed() }
      ),
      loose
    }))
    expect(prior()).toBe(true)
    await saveFolders(({ folders, loose }) => ({
      folders: folders.map((f) => (f.id === 'api' ? { ...f, keys: ['local/out'] } : f)),
      loose
    }))
    expect(prior()).toBeUndefined()
    expect(readBotFolders()[0]?.folded).toBe(false)
  }
)

it.each([false, true])(
  'retains the fold before a reveal and a later click (main saw the move first: %s)',
  async (early) => {
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [{ id: 'team', name: 'Team', keys: ['local/out', 'local/here'], folded: true }]
      })
    )
    const transfer = 'mixed:1:1'
    const send = () => snapshotBotFolderHandoff(transfer, new Set(['team']), ['out'])
    if (early) {
      send()
    }
    unfoldBotFolder('local/here', () => true)
    await setImmediate()
    expect(readBotFolders()[0]?.folded).toBe(false)
    toggleBotFolder(readBotFolders()[0]!)
    await setImmediate()
    if (!early) {
      send()
    }
    expect(readBotFolders()[0]?.folded).toBe(true)
    expect(readBotFolderHandoff(transfer, readBotFolders()).get('team')).toBe(true)
  }
)

it.each(['arrival', 'queued reveal', 'other folder'])(
  'preserves a move before a later reveal and click across a %s',
  async (scenario) => {
    const arrived = scenario === 'arrival'
    let now = scenario === 'queued reveal' ? 90 : 110
    const gate = Promise.withResolvers<void>()
    vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: (_: string, run: () => boolean) => gate.promise.then(run) }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          { id: 'team', name: 'Team', keys: ['local/out', 'local/here'], folded: !arrived },
          { id: 'other', name: 'Other', keys: ['local/elsewhere'] }
        ]
      })
    )
    const move = 'mixed:1:100'
    const depart = () => snapshotBotFolderHandoff(move, new Set(['team']), ['out'])
    if (scenario !== 'queued reveal') {
      depart()
      gate.resolve()
    }
    if (arrived) {
      await saveFolders((layout) => ({
        ...layout,
        folders: layout.folders.map((f) => (f.id === 'team' ? { ...f, folded: true } : f))
      }))
    }
    unfoldBotFolder('local/here', () => true)
    if (scenario === 'queued reveal') {
      now = 110
      gate.resolve()
    }
    await setImmediate()
    expect(readBotFolders()[0]?.folded).toBe(false)
    if (scenario === 'other folder') {
      for (let i = 0; i < 40; i++) {
        toggleBotFolder(readBotFolders()[1]!)
        await setImmediate()
      }
    }
    now = 120
    toggleBotFolder(readBotFolders()[0]!)
    await setImmediate()
    if (scenario === 'queued reveal') {
      depart()
    }
    expect(readBotFolders()[0]?.folded).toBe(true)
    expect(readBotFolderHandoff(move, readBotFolders()).get('team')).toBe(!arrived)
    expect(foldsBeforeLaterClicks(move).get('team')).toBe(!arrived)
  }
)

it('keeps the move boundary while later reveals displace its fold from recent history', async () => {
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  const others = Array.from({ length: 32 }, (_, i) => ({
    id: `other-${i}`,
    name: `Other ${i}`,
    keys: [`local/${i}`],
    folded: true
  }))
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [
        { id: 'team', name: 'Team', keys: ['local/out', 'local/here'], folded: true },
        ...others
      ]
    })
  )
  const move = 'delayed:1:1'
  unfoldBotFolder('local/here', () => true)
  for (const folder of others) {
    unfoldBotFolder(folder.keys[0]!, () => true)
  }
  await setImmediate()
  expect(readBotFolders().every((folder) => !folder.folded)).toBe(true)
  expect(foldsBeforeLaterClicks(move).get('team')).toBe(true)
  toggleBotFolder(readBotFolders()[0]!)
  await setImmediate()
  expect(foldsBeforeLaterClicks(move).get('team')).toBe(true)
  snapshotBotFolderHandoff(move, new Set(['team']), ['out'])
  expect(readBotFolderHandoff(move, readBotFolders()).get('team')).toBe(true)
  await saveFolders((layout) => ({
    ...layout,
    folders: layout.folders.map((f) => (f.id === 'team' ? { ...f, keys: ['local/other'] } : f))
  }))
  expect(foldsBeforeLaterClicks(move).has('team')).toBe(false)
  expect(readBotFolderHandoff(move, readBotFolders()).has('team')).toBe(false)
})

it('distinguishes moves before a close, during it and after a reveal across unrelated clicks', async () => {
  let now = 110
  vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [
        { id: 'team', name: 'Team', keys: ['local/here'] },
        { id: 'other', name: 'Other', keys: ['local/elsewhere'] }
      ]
    })
  )
  toggleBotFolder(readBotFolders()[0]!)
  await setImmediate()
  expect(readBotFolders()[0]?.folded).toBe(true)
  now = 120
  unfoldBotFolder('local/here', () => true)
  await setImmediate()
  expect(readBotFolders()[0]?.folded).toBe(false)
  for (let i = 0; i < 32; i++) {
    now++
    toggleBotFolder(readBotFolders()[1]!)
    await setImmediate()
  }
  const atMove = (id: string) =>
    foldsBeforeLaterClicks(id).get('team') ?? readBotFolders()[0]?.folded
  expect(atMove('delayed:1:100')).toBe(false)
  expect(atMove('delayed:2:115')).toBe(true)
  expect(atMove('delayed:3:125')).toBe(false)
})

it.each(['another click', 'a returning fold'])(
  'settles each delayed move at its own boundary after %s and unrelated saves',
  async (last) => {
    let now = 110
    vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          { id: 'team', name: 'Team', keys: ['local/out', 'local/here'] },
          { id: 'other', name: 'Other', keys: ['local/elsewhere'] }
        ]
      })
    )
    toggleBotFolder(readBotFolders()[0]!)
    await setImmediate()
    now = 120
    unfoldBotFolder('local/here', () => true)
    await setImmediate()
    if (last === 'another click') {
      now = 130
      toggleBotFolder(readBotFolders()[0]!)
      await setImmediate()
    }
    for (let i = 0; i < 32; i++) {
      now++
      toggleBotFolder(readBotFolders()[1]!)
      await setImmediate()
    }
    const moves = ['team:1:100', 'team:2:115', 'team:3:125']
    const read = () =>
      moves.map((move) => foldsBeforeLaterClicks(move).get('team') ?? readBotFolders()[0]?.folded)
    expect(read()).toEqual([false, true, false])
    for (const move of moves) {
      snapshotBotFolderHandoff(move, new Set(['team']), ['out'])
    }
    now = 200
    await saveFolders((layout) => ({
      ...layout,
      folders: layout.folders.map((f) => (f.id === 'team' ? { ...f, folded: true } : f))
    }))
    const folds = readBotFolders()
    expect(folds[0]?.folded).toBe(true)
    expect(moves.map((move) => readBotFolderHandoff(move, folds).get('team'))).toEqual([
      false,
      true,
      false
    ])
    expect(read()).toEqual([false, true, false])
  }
)

const outages = [1, 2, 30, 31, 64].map((failures) => ({ failures, retry: false }))
it.each([...outages, { failures: 31, retry: true }])(
  'preserves departures across $failures failed mirror updates (recovered in between: $retry)',
  async ({ failures, retry }) => {
    let now = 100
    let reject = false
    let groups: string[] = []
    vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    vi.stubGlobal('api', {
      ui: {
        set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
          if (reject) {
            throw new Error('Mirror unavailable')
          }
          groups = botFolderHandoffKeys(botSidebarFolders)
        }
      }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [{ id: 'team', name: 'Team', keys: ['local/out', 'local/here'], folded: true }]
      })
    )
    const stop = installBotFolderMirror()
    try {
      await setImmediate()
      reject = true
      unfoldBotFolder('local/here', () => true)
      await setImmediate()
      expect(readBotFolders()[0]?.folded).toBe(false)
      const source = { collapsedGroups: groups, botChatFolds: {} }
      expect(source.collapsedGroups).toEqual(['bot-folder:team'])
      for (let i = 0; i < (retry ? 68 : 64); i++) {
        reject = retry ? i > 0 && i <= failures : i < failures - 1
        now += 10
        toggleBotFolder(readBotFolders()[0]!)
        await setImmediate()
      }
      if (retry) {
        expect(foldsBeforeLaterClicks('mirror:2:125', source).get('team')).toBe(false)
      }
      const move = 'mirror:1:105'
      const earlier = foldsBeforeLaterClicks(move, source)
      expect(earlier.get('team')).toBe(false)
      const folders = readBotFolders()
      snapshotBotFolderHandoff(move, new Set(['team']), ['out'], [], { folders, earlier })
      expect(readBotFolderHandoff(move, folders).get('team')).toBe(false)
    } finally {
      stop()
    }
  }
)

it('uses the saved result of a queued fold when later writes outlive both histories', async () => {
  let now = 100
  const gate = Promise.withResolvers<void>()
  vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
  vi.stubGlobal('navigator', {
    locks: {
      request: (_: string, run: () => boolean) => gate.promise.then(run),
      query: async () => ({ pending: now === 100 ? [{ name: BOT_FOLDER_KEY }] : [] })
    }
  })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({ folders: [{ id: 'team', name: 'Team', keys: ['local/here'] }] })
  )
  toggleBotFolder(readBotFolders()[0]!)
  await setImmediate()
  const move = 'queued:1:105'
  now = 110
  gate.resolve()
  await setImmediate()
  expect(readBotFolders()[0]?.folded).toBe(true)
  for (let i = 0; i < 65; i++) {
    now += 100
    toggleBotFolder(readBotFolders()[0]!)
    await setImmediate()
  }
  const folders = readBotFolders()
  expect(folders[0]?.folded).toBe(false)
  const earlier = foldsBeforeLaterClicks(move, {
    collapsedGroups: ['bot-folder:team'],
    pendingBotFolderFolds: [['team', true]],
    savedBotFolderFolds: [['team', false]],
    botChatFolds: {}
  })
  expect(earlier.get('team')).toBe(true)
  snapshotBotFolderHandoff(move, new Set(['team']), ['out'], [['team', true]], { folders, earlier })
  expect(readBotFolderHandoff(move, folders).get('team')).toBe(true)
})

it('keeps the tree, manual slots and direct members after an older client saves a fold', async () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, save: () => boolean) => Promise.resolve(save()) }
  })
  try {
    const layout = readFolderLayout(
      JSON.stringify({
        folders: [
          {
            id: 'team',
            name: 'Engineering',
            keys: ['local/first', 'folder:backend', 'local/last']
          },
          { id: 'other', name: 'Operations', keys: ['local/ops'] },
          { id: 'backend', name: 'Backend', keys: ['folder:api', 'local/backend'] },
          { id: 'api', name: 'API', keys: ['local/api'] }
        ],
        loose: ['local/loose', 'folder:other']
      })
    )
    expect(await saveFolders(() => layout)).toBe(true)

    const legacyEdit: unknown = JSON.parse(
      localStorage.getItem(BOT_FOLDER_KEY) ?? '',
      (key, value: unknown) => {
        if (key === 'keys' && Array.isArray(value)) {
          return value.filter(
            (member: unknown) => typeof member === 'string' && !member.startsWith('folder:')
          )
        }
        return value && typeof value === 'object' && 'id' in value && value.id === 'team'
          ? { ...value, folded: true }
          : value
      }
    )
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(legacyEdit))

    const restored = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
    expect(
      listBotFolders(restored).map(({ folder, depth }) => [
        folder.id,
        depth,
        folder.folded,
        folder.keys
      ])
    ).toEqual([
      ['team', 0, true, ['local/first', 'folder:backend', 'local/last']],
      ['backend', 1, false, ['folder:api', 'local/backend']],
      ['api', 2, false, ['local/api']],
      ['other', 0, false, ['local/ops']]
    ])
    expect(restored.loose).toEqual(['local/loose', 'folder:other'])
    expect(normalizeBotFolderMirror(legacyEdit).folders.map(({ id, keys }) => [id, keys])).toEqual([
      ['team', ['local/first', 'local/last']],
      ['backend', ['local/backend']],
      ['api', ['local/api']],
      ['other', ['local/ops']]
    ])
  } finally {
    localStorage.removeItem(BOT_FOLDER_KEY)
    if (originalLocks) {
      Object.defineProperty(navigator, 'locks', originalLocks)
    } else {
      Reflect.deleteProperty(navigator, 'locks')
    }
  }
})

it('keeps root slots when a flat client moves a trailing child ahead of the first root', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'a', name: 'A', keys: [] },
        { id: 'b', name: 'B', keys: ['folder:c'] },
        { id: 'c', name: 'C', keys: ['local/bot'] }
      ],
      loose: ['local/loose', 'folder:b']
    })
  )
  const {
    folders: [a, b, c]
  } = JSON.parse(serializeFolderLayout(layout))
  // A flat reorder refills both trailing folder slots from the new folder list.
  const restored = readFolderLayout(
    JSON.stringify({
      folders: [c, a, b],
      loose: ['local/loose', 'folder:a', 'folder:b']
    })
  )
  expect(rootOrder(restored)).toEqual(['folder:a', 'local/loose', 'folder:b'])
})

it('keeps outstanding departures separate when a deferred choice is withdrawn', () => {
  const { folders } = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'team', name: 'Team', keys: ['folder:api'] },
        { id: 'api', name: 'API', keys: ['local/crew'] },
        { id: 'other', name: 'Other', keys: ['local/resident'], folded: true }
      ]
    })
  )
  const choices = new Map([
    ['team', true],
    ['api', true],
    ['other', false]
  ])
  shareBotFolderFolds(folders, new Map(), choices)
  snapshotBotFolderHandoff('first', new Set(['team', 'api']))
  snapshotBotFolderHandoff('second', new Set(['other']))
  shareBotFolderFolds(folders, new Map())
  for (let i = 0; i < 64; i++) {
    snapshotBotFolderHandoff(`unrelated-${i}`, new Set())
  }
  withdrawBotFolderHandoff('api')

  expect([...readBotFolderHandoff('first', folders)]).toEqual([['team', true]])
  expect([...readBotFolderHandoff('second', folders)]).toEqual([['other', false]])
  expect([...readBotFolderHandoff('unrelated', folders)]).toEqual([])
})

it.each([true, false])(
  'retains the captured parent click across a second save (first saved %s)',
  async (saved) => {
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    const gate = Promise.withResolvers<void>()
    vi.stubGlobal('navigator', {
      locks: { request: (_: string, run: () => boolean) => gate.promise.then(run) }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          { id: 'team', name: 'Team', keys: ['folder:api', 'remote:lab/crew'] },
          { id: 'api', name: 'API', keys: ['local/crew'] }
        ]
      })
    )
    const storage = localStorage
    let first = true
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      setItem(key: string, value: string) {
        if (key === BOT_FOLDER_KEY && first && !saved) {
          first = false
          throw new Error('Write unavailable')
        }
        storage.setItem(key, value)
      }
    })
    toggleBotFolder(readBotFolders()[0]!)
    const transfer = `session:1:${performance.timeOrigin + performance.now()}`
    const depart = () =>
      snapshotBotFolderHandoff(transfer, new Set(['team']), ['crew'], [['team', true]])
    if (saved) {
      depart()
    }
    gate.resolve()
    await setImmediate()
    expect(readBotFolders()[0]!.folded).toBe(saved)
    toggleBotFolder(readBotFolders()[0]!)
    await setImmediate()
    if (!saved) {
      depart()
    }
    const current = readBotFolders()
    expect(current[0]!.folded).toBe(!saved)
    expect(readBotFolderHandoff(transfer, current).get('team') ?? current[0]!.folded).toBe(saved)
    const changed = current.map((folder) =>
      folder.id === 'api' ? { ...folder, keys: [...folder.keys, 'local/reviewer'] } : folder
    )
    expect(readBotFolderHandoff(transfer, changed).has('team')).toBe(false)
  }
)

it.each([true, false])(
  'keeps a queued reversal only when shared before departure (%s)',
  async (shared) => {
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    const gate = Promise.withResolvers<void>()
    vi.stubGlobal('navigator', {
      locks: { request: (_: string, run: () => boolean) => gate.promise.then(run) }
    })
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({ folders: [{ id: 'team', name: 'Team', keys: ['local/crew'] }] })
    )
    const original = localStorage
    const row = readBotFolders()[0]!
    toggleBotFolder(row)
    if (!shared) {
      rejectHandoffWrites()
    }
    toggleBotFolder(row)
    const transfer = `flight:1:${performance.timeOrigin + performance.now()}`
    const native = new Map([['team', true]])
    snapshotBotFolderHandoff(transfer, new Set(['team']), ['crew'], [...native])
    vi.stubGlobal('localStorage', original)
    gate.resolve()
    await setImmediate()
    expect(readBotFolders()[0]!.folded).toBe(false)
    expect(readBotFolderHandoff(transfer, readBotFolders(), native).get('team')).toBe(!shared)
  }
)

function rejectHandoffWrites() {
  const storage = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.getItem(key),
    removeItem: (key: string) => storage.removeItem(key),
    setItem: (key: string, value: string) => {
      if (key === `${BOT_FOLDER_KEY}.handoff`) {
        throw new Error('Journal unavailable')
      }
      storage.setItem(key, value)
    }
  })
}

it('replays the open state from before a later click when the journal cannot be written', async () => {
  rejectHandoffWrites()
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [{ id: 'team', name: 'Team', keys: ['local/crew', 'local/resident'] }]
    })
  )
  const transfer = 'previous:1:1'
  snapshotBotFolderHandoff(transfer, new Set(['team']), ['crew'])
  toggleBotFolder(readBotFolders()[0]!)
  await setImmediate()
  expect(readBotFolders()[0]!.folded).toBe(true)
  const received: boolean[] = []
  followBotFolderHandoff(transfer, new Set(['team']), (_, done, source) => {
    if (done && source && source !== 'reset') {
      received.push(...(source.settled ?? []).map(([, folded]) => folded))
    }
  })
  await vi.waitFor(() => expect(received).toEqual([false]))
  expect(receivingBotFolderOrigins()).toEqual([])
})

it.each(['empty', 'candidate', 'displayed'])(
  'retires a late %s transfer without adopting a more recent layout',
  async (mode) => {
    rejectHandoffWrites()
    const transfer = 'missed:1:1'
    const member = new Set(['team'])
    snapshotBotFolderHandoff(transfer, member, ['crew'])
    for (let i = 2; i <= 35; i++) {
      snapshotBotFolderHandoff(`missed:${i}:${i}`, mode === 'empty' ? new Set() : member)
    }
    const updates: string[][] = []
    followBotFolderHandoff(
      transfer,
      member,
      (ids, done) => {
        if (done) {
          updates.push([...ids])
        }
      },
      mode === 'displayed' ? new Map([['team', false]]) : undefined,
      mode === 'candidate' ? new Map([['team', true]]) : undefined
    )
    await vi.waitFor(() => expect(updates).toEqual([[]]))
    expect(receivingBotFolderOrigins()).toEqual([])
  }
)

it('retires a failed parent before a late handoff without dropping the pending child', async () => {
  rejectHandoffWrites()
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [
        { id: 'team', name: 'Team', keys: ['folder:api'] },
        { id: 'api', name: 'API', keys: ['local/crew'] }
      ]
    })
  )
  const folders = readBotFolders()
  const clicks = new Map([
    ['team', { folded: true }],
    ['api', { folded: true }]
  ])
  const captured = shareBotFolderFolds(folders, clicks)
  clicks.delete('team')
  shareBotFolderFolds(folders, clicks)
  const ids = new Set(captured.keys())
  snapshotBotFolderHandoff('late:1', ids, ['local|folder:crew-home'], [...captured])
  followBotFolderHandoff('late:1', ids, () => {}, undefined, captured)
  await vi.waitFor(() => expect(receivingBotFolderOrigins()).toEqual([['api', 'late:1', true]]))
})

it('rejects a reveal under the lock when its folder moves to a different ancestor', async () => {
  const waiting = Promise.withResolvers<() => boolean>()
  const finished = Promise.withResolvers<boolean>()
  vi.stubGlobal('navigator', {
    locks: {
      request: (_: string, run: () => boolean) => {
        waiting.resolve(run)
        return finished.promise
      }
    }
  })
  const layout = (parent: string) =>
    JSON.stringify({
      folders: [
        { id: parent, name: parent, keys: ['folder:api'], folded: true },
        { id: 'api', name: 'API', keys: ['local/crew'], folded: true }
      ]
    })
  localStorage.setItem(BOT_FOLDER_KEY, layout('before'))
  const rejected: string[] = []
  const expected = { id: 'api', onFailure: () => rejected.push('api') }
  expect(unfoldBotFolder('local/crew', () => true, expected)).toBe(true)
  const commit = await waiting.promise
  localStorage.setItem(BOT_FOLDER_KEY, layout('after'))
  finished.resolve(commit())
  expect(rejected).toEqual(['api'])
  await setImmediate()
  expect(rejected).toEqual(['api'])
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(layout('after'))
})

it('applies both clicks on the same rendered folder while its first save waits', async () => {
  const lock = Promise.withResolvers<void>()
  let queue = lock.promise
  let mirrored: boolean | undefined
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        mirrored = botFolderHandoffKeys(botSidebarFolders).includes('bot-folder:double')
      }
    }
  })
  vi.stubGlobal('navigator', {
    locks: {
      request: (_: string, run: () => boolean) => {
        const saved = queue.then(run)
        queue = saved.then(() => {})
        return saved
      }
    }
  })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [{ id: 'double', name: 'Double', keys: [], folded: false }]
    })
  )
  const row = readBotFolders()[0]!
  toggleBotFolder(row)
  const first = mirrored
  toggleBotFolder(row)
  const second = readBotFolderHandoff(undefined, readBotFolders()).get(row.id)
  lock.resolve()
  await queue
  expect([first, second, readBotFolders()[0]?.folded, mirrored]).toEqual([
    true,
    false,
    false,
    false
  ])
})

it('tells main the saved fold again when a new one could not be saved', async () => {
  const folds: { handoff: string[]; phone: boolean[] }[] = []
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        folds.push({
          handoff: botFolderHandoffKeys(botSidebarFolders),
          phone: normalizeBotFolderMirror(botSidebarFolders).folders.map(({ folded }) => folded)
        })
      }
    }
  })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  await saveFolders((layout) => ({
    ...layout,
    folders: [
      { id: 'f', name: 'Release', icon: { type: 'emoji', emoji: '🚀' }, keys: ['a'], folded: false }
    ]
  }))
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('full')) } })
  toggleBotFolder(readBotFolders()[0]!)
  await vi.waitFor(() =>
    expect(folds).toEqual([
      { handoff: ['bot-folder:f'], phone: [false] },
      { handoff: [], phone: [false] }
    ])
  )
})

it('preserves child slots while keeping direct order and membership from a flat writer', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        {
          id: 'engineering',
          name: 'Engineering',
          keys: ['folder:backend', 'local/notes', 'folder:frontend', 'local/review']
        },
        { id: 'backend', name: 'Backend', keys: ['local/backend'] },
        { id: 'frontend', name: 'Frontend', keys: ['local/frontend'] }
      ]
    })
  )
  const stored = serializeFolderLayout(layout)
  const legacyWrite: unknown = JSON.parse(stored, (field, value: unknown) => {
    if (field !== 'keys' || !Array.isArray(value) || !value.includes('local/notes')) {
      return value
    }
    const opaque = value.filter(
      (key: unknown) => typeof key === 'string' && key.startsWith('\u0000')
    )
    return ['local/review', 'remote:test/new', ...opaque]
  })
  const restored = readFolderLayout(JSON.stringify(legacyWrite))
  expect(restored.folders[0]?.keys).toEqual([
    'folder:backend',
    'local/review',
    'folder:frontend',
    'remote:test/new'
  ])
  expect(readFolderLayout(serializeFolderLayout(restored))).toEqual(restored)
})
