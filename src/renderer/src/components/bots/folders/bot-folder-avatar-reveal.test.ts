// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOwnershipSnapshot } from '@/app-shell/window-ownership/arriving-folds'
import { restoreBotFolderOrigins } from '@/app-shell/window-ownership/bot-folder-arrivals'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  botFolderFoldKey,
  botFolderHandoffKeys,
  botFolderMirrorOf,
  normalizeBotFolderMirror,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import {
  workspaceIdentityOf,
  type WindowFolds,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import {
  receivingBotFolderOrigins,
  shareBotFolderFolds,
  snapshotBotFolderHandoff,
  stopReceivingBotFolds
} from './bot-folder-handoff'
import {
  deferSaves,
  notifyHandoff,
  rejectWrites,
  waitForDeparture
} from './bot-folder-handoff-test-support'
import { moveToFolder, reorderFolder, type FolderLayout } from './bot-sidebar-folders'
import {
  installBotFolderMirror,
  readBotFolderEntryFolded,
  readBotFolders,
  saveFolders,
  startBotFolderReveal,
  toggleBotFolder,
  unfoldBotFolder
} from './bot-folder-storage'

afterEach(() => {
  stopReceivingBotFolds()
  snapshotBotFolderHandoff(undefined)
  vi.unstubAllGlobals()
  localStorage.clear()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  useAppStore.setState({ collapsedGroups: new Set(), botChatFolds: {} })
})

const botKey = 'runtime:primary/reviewer'
const foldedFolders: FolderLayout = {
  folders: [
    {
      id: 'source',
      name: 'Source',
      icon: 'Layers',
      keys: [botKey, 'runtime:other/reviewer'],
      folded: true
    },
    { id: 'destination', name: 'Destination', icon: 'Layers', keys: [], folded: true }
  ],
  loose: []
}
const moved = moveToFolder(foldedFolders, [botKey], { folder: 'destination' })
const missingSource: FolderLayout = {
  ...foldedFolders,
  folders: foldedFolders.folders.filter(({ id }) => id !== 'source')
}
const foldedGroups = [botFolderFoldKey('source'), botFolderFoldKey('destination')]

const claims = (['runtime:primary', 'runtime:other'] as const).map((hostId) => ({
  kind: 'bot' as const,
  hostId,
  botId: 'reviewer',
  homeWorkspaceKey: 'folder:home'
}))

const workspaces = claims.map(({ hostId, homeWorkspaceKey }) =>
  workspaceIdentityOf(hostId, homeWorkspaceKey)
)

function arrive(folds: WindowFolds, target: 'new' | 'empty' | 'partial', here = foldedGroups) {
  const windowKey = 'target'
  const owners = workspaces.map((workspace) => [workspace, windowKey])
  vi.stubGlobal('api', {
    ownership: { windowKey, windowKind: 'bot' },
    ui: { set: async () => {} }
  })
  useAppStore.setState({
    collapsedGroups: new Set(target === 'new' ? folds.collapsedGroups : here)
  })
  setWindowOwnershipSnapshot(
    {
      claims: target === 'partial' ? [{ windowKey, claims: claims.slice(1) }] : [],
      ownerByWorkspace: target === 'partial' ? Object.fromEntries(owners.slice(1)) : {}
    },
    { hydrated: target !== 'new' }
  )
  const snapshot = { claims: [{ windowKey, claims }], ownerByWorkspace: Object.fromEntries(owners) }
  applyOwnershipSnapshot({ ...snapshot, foldsByWindow: { main: folds } })
  applyOwnershipSnapshot(snapshot)
  expect(useAppStore.getState().collapsedGroups.has('bot-folder:destination')).toBe(true)
  return readBotFolderEntryFolded(botKey, 'source')
}

function mainWindow(folded: boolean, mirror: 'current' | 'delayed' | 'failed' = 'current') {
  const folder = { ...foldedFolders.folders[0]!, folded }
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({ folders: [folder, foldedFolders.folders[1]], loose: [] })
  )
  let persisted = folded ? foldedGroups : ['bot-folder:destination']
  vi.stubGlobal('api', {
    ownership: { windowKey: 'main', windowKind: 'main' },
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        if (mirror === 'failed') {
          throw new Error('mirror unavailable')
        }
        if (mirror === 'current' && botSidebarFolders) {
          persisted = botFolderHandoffKeys(botSidebarFolders)
        }
      }
    }
  })
  let transfer = 0
  const handoff = (): WindowFolds => {
    const botFolderHandoffId = `transfer-${++transfer}`
    snapshotBotFolderHandoff(botFolderHandoffId)
    return {
      collapsedGroups: persisted,
      botChatFolds: {},
      departedWorkspaces: workspaces,
      botFolderHandoffId
    }
  }
  return { folder, handoff, api: window.api }
}

it.each(['new', 'empty'] as const)(
  'keeps the folded 101st folder after it enters the mirror before main republishes to a %s window',
  (target) => {
    const others = Array.from({ length: 99 }, (_, i) => ({
      id: String(i),
      name: 'Other',
      folded: false,
      icon: 'Layers',
      keys: []
    }))
    const layout = { folders: [...others, ...foldedFolders.folders.toReversed()], loose: [] }
    const stale = botFolderHandoffKeys(botFolderMirrorOf(layout))
    expect(stale).toEqual(['bot-folder:destination'])
    const reordered = reorderFolder(layout, 'folder:source', 'folder:destination', false)
    expect(reordered.folders[99]?.id).toBe('source')
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(reordered))
    const folds = { collapsedGroups: stale, botChatFolds: {}, departedWorkspaces: workspaces }
    expect(arrive(folds, target, stale)).toBe(true)
  }
)

it.each(['new', 'empty', 'partial'] as const)(
  'carries a committed avatar reveal to a %s window while the native mirror is stale',
  (target) => {
    const { handoff } = mainWindow(true, target === 'new' ? 'failed' : 'delayed')
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure: vi.fn() })).toBe(true)
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(false)
    expect(arrive(handoff(), target)).toBe(target === 'partial')
  }
)

it('keeps committed placements without a sidebar when a slower mirror write finishes', async () => {
  const blocked = Promise.withResolvers<void>()
  let mirror: BotFolderMirror = { folders: [] }
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        if (!botSidebarFolders.folders.length) {
          await blocked.promise
        }
        mirror = normalizeBotFolderMirror(botSidebarFolders)
      }
    }
  })
  const finish = deferSaves()
  const stop = installBotFolderMirror()
  try {
    const saving = saveFolders(() => foldedFolders)
    await finish()
    expect(await saving).toBe(true)
    blocked.resolve()
    await setImmediate()
    expect(mirror.folders.map((folder) => folder.keys)).toEqual([
      ['runtime:primary/reviewer', 'runtime:other/reviewer'],
      []
    ])

    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(moved))
    window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY }))
    expect(mirror.folders.map((folder) => folder.keys)).toEqual([
      ['runtime:other/reviewer'],
      ['runtime:primary/reviewer']
    ])
  } finally {
    stop()
    blocked.resolve()
  }
})

it.each([true, false])(
  'moves a heading toggled from folded=%s before the lock commits',
  async (folded) => {
    const { folder, handoff, api } = mainWindow(folded)
    const finish = deferSaves()
    toggleBotFolder(folder)
    expect(readBotFolders()[0]?.folded).toBe(folded)
    const moving = handoff()
    const carried = arrive(moving, 'empty')
    vi.stubGlobal('api', api)
    await finish()
    expect(carried).toBe(!folded)
    expect(arrive(moving, 'new')).toBe(!folded)
    expect(arrive(moving, 'partial', ['bot-folder:destination'])).toBe(false)
  }
)

it.each([
  { folded: true, via: 'direct' },
  { folded: false, via: 'direct' },
  { folded: true, via: 'reload' },
  { folded: false, via: 'forward' },
  { folded: true, via: 'withdrawn preview' },
  { folded: false, via: 'replaced publication' },
  { folded: false, via: 'later click' }
])(
  'waits for the saved change from folded=$folded when only the native preview arrived ($via)',
  ({ folded, via }) => {
    const { folder } = mainWindow(folded)
    const preview: WindowFolds = {
      collapsedGroups: folded ? ['bot-folder:destination'] : foldedGroups,
      botChatFolds: {},
      pendingBotFolderFolds: [['source', !folded]],
      botFolderHandoffId: 'missing'
    }
    if (via === 'withdrawn preview' || via === 'replaced publication') {
      shareBotFolderFolds(readBotFolders(), new Map([['source', { folded: !folded }]]))
      expect(arrive(preview, 'empty')).toBe(!folded)
      const key = `${BOT_FOLDER_KEY}.handoff`
      const oldValue = localStorage.getItem(key)
      localStorage.removeItem(key)
      if (via === 'replaced publication') {
        shareBotFolderFolds(readBotFolders(), new Map([['destination', { folded: false }]]))
      }
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: null }))
      expect(readBotFolderEntryFolded(botKey, 'source')).toBe(folded)
    } else {
      expect(arrive(preview, 'empty')).toBe(folded)
    }
    const origins = receivingBotFolderOrigins()
    if (via === 'reload') {
      stopReceivingBotFolds()
      restoreBotFolderOrigins(origins)
    } else if (via === 'forward') {
      stopReceivingBotFolds()
      const owners = (windowKey: string) => ({
        claims: [{ windowKey, claims }],
        ownerByWorkspace: Object.fromEntries(workspaces.map((ws) => [ws, windowKey]))
      })
      setWindowOwnershipSnapshot(owners('relay'), { hydrated: true })
      applyOwnershipSnapshot({
        ...owners('target'),
        foldsByWindow: {
          relay: { collapsedGroups: [], botChatFolds: {}, botFolderOrigins: origins }
        }
      })
    }
    const oldValue = localStorage.getItem(BOT_FOLDER_KEY)
    const newValue = JSON.stringify({
      folders: [{ ...folder, folded: !folded }, foldedFolders.folders[1]],
      loose: []
    })
    if (via !== 'later click') {
      localStorage.setItem(BOT_FOLDER_KEY, newValue)
    }
    window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY, oldValue, newValue }))
    if (via === 'later click') {
      window.dispatchEvent(
        new StorageEvent('storage', { key: BOT_FOLDER_KEY, oldValue: newValue, newValue: oldValue })
      )
    }
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(!folded)
    expect(receivingBotFolderOrigins()).toEqual([])
  }
)

it('rolls back two folders independently when a pop-out forwards one departure in two moves', () => {
  const windowKey = 'target'
  vi.stubGlobal('api', { ownership: { windowKey, windowKind: 'bot' }, ui: { set: async () => {} } })
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(moved))
  const pending = new Map(moved.folders.map(({ id }) => [id, { folded: false }]))
  shareBotFolderFolds(moved.folders, pending)
  snapshotBotFolderHandoff('t')
  const snapshot = (n: number) => ({
    claims: [{ windowKey, claims: claims.slice(0, n) }],
    ownerByWorkspace: Object.fromEntries(
      workspaces.map((ws, i) => [ws, i < n ? windowKey : 'relay'])
    )
  })
  setWindowOwnershipSnapshot(snapshot(0), { hydrated: true })
  for (const n of [1, 2]) {
    applyOwnershipSnapshot({
      ...snapshot(n),
      foldsByWindow: {
        relay: {
          collapsedGroups: [],
          botChatFolds: {},
          botFolderOrigins: [
            ['destination', 't'],
            ['source', 't']
          ]
        }
      }
    })
  }
  const withdraw = (id: string) => {
    pending.delete(id)
    shareBotFolderFolds(moved.folders, pending)
    notifyHandoff()
    return [...useAppStore.getState().collapsedGroups].sort()
  }
  expect(withdraw('destination')).toEqual(['bot-folder:destination'])
  expect(withdraw('source')).toEqual(['bot-folder:destination', 'bot-folder:source'])
})

function captureMove(saved: boolean, pending?: boolean): WindowFolds {
  return {
    collapsedGroups: (pending ?? saved) ? foldedGroups : ['bot-folder:destination'],
    botChatFolds: {},
    botFolderHandoffId: `session:1:${performance.timeOrigin + performance.now()}`,
    savedBotFolderFolds: pending === undefined ? undefined : [['source', saved]],
    pendingBotFolderFolds: pending === undefined ? [] : [['source', pending]]
  }
}

function publishDeparture(move: WindowFolds): void {
  const { botFolderHandoffId: id, pendingBotFolderFolds: pending } = move
  snapshotBotFolderHandoff(id, new Set(['source']), workspaces, pending)
}

it('keeps a failed departure rolled back when a later click saves the same fold', async () => {
  const { folder, api } = mainWindow(false)
  const finish = deferSaves()
  toggleBotFolder(folder)
  const preview = captureMove(false, true)
  expect(arrive(preview, 'empty')).toBe(true)
  const receiver = window.api
  const deliver = (key: string, oldValue: string | null) => {
    vi.stubGlobal('api', receiver)
    window.dispatchEvent(
      new StorageEvent('storage', { key, oldValue, newValue: localStorage.getItem(key) })
    )
    return readBotFolderEntryFolded(botKey, 'source')
  }
  const journal = `${BOT_FOLDER_KEY}.handoff`
  const live = localStorage.getItem(journal)
  vi.stubGlobal('api', api)
  await finish(true)
  expect(deliver(journal, live)).toBe(false)

  vi.stubGlobal('api', api)
  const before = localStorage.getItem(BOT_FOLDER_KEY)
  toggleBotFolder(folder)
  const later = localStorage.getItem(journal)
  await finish()
  expect(readBotFolders()[0]?.folded).toBe(true)
  expect(deliver(BOT_FOLDER_KEY, before)).toBe(false)
  expect(deliver(journal, later)).toBe(false)
  vi.stubGlobal('api', api)
  publishDeparture(preview)
  expect(deliver(journal, null)).toBe(false)
  expect(receivingBotFolderOrigins()).toEqual([])
})

it.each([
  { mirror: 'current', joined: false },
  { mirror: 'delayed', joined: false },
  { mirror: 'current', joined: true }
])(
  'keeps the committed departure only for the same branch ($mirror mirror, joined=$joined)',
  async ({ mirror, joined }) => {
    const { folder } = mainWindow(true)
    const finish = deferSaves()
    toggleBotFolder(folder)
    const preview = captureMove(true, mirror === 'current' ? false : undefined)
    publishDeparture(preview)
    await finish()
    expect(readBotFolders()[0]?.folded).toBe(false)
    toggleBotFolder(readBotFolders()[0]!)
    await finish()
    expect(readBotFolders()[0]?.folded).toBe(true)
    if (joined) {
      const layout = moveToFolder(foldedFolders, ['local/new'], { folder: 'source' })
      localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    }
    expect(arrive(preview, 'empty')).toBe(joined)
    expect(receivingBotFolderOrigins()).toEqual([])
  }
)

it.each([
  { journal: true, order: 'before', reveal: false },
  { journal: false, order: 'before', reveal: false },
  { journal: false, order: 'after', reveal: false },
  { journal: true, order: 'before', reveal: true },
  { journal: true, order: 'after', reveal: true },
  { journal: false, order: 'after', reveal: true }
])(
  'keeps the departure fold when main sees the move $order a click (journal=$journal, reveal=$reveal)',
  async ({ journal, order, reveal }) => {
    mainWindow(reveal)
    if (!journal) {
      rejectWrites()
    }
    const finish = deferSaves()
    const moving = captureMove(reveal)
    if (order === 'before') {
      publishDeparture(moving)
    }
    if (reveal) {
      unfoldBotFolder('runtime:other/reviewer', () => true)
      await finish()
      expect(readBotFolders()[0]?.folded).toBe(false)
    }
    toggleBotFolder(readBotFolders()[0]!)
    await finish()
    if (order === 'after') {
      publishDeparture(moving)
    }
    expect(readBotFolders()[0]?.folded).toBe(true)
    expect(arrive(moving, 'empty')).toBe(reveal)
    await waitForDeparture()
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(reveal)
    expect(receivingBotFolderOrigins()).toEqual([])
  }
)

it('keeps the departure fold when two other saves reach the recipient before main processes the move', async () => {
  const { folder } = mainWindow(false)
  const finish = deferSaves()
  const moving = captureMove(false)
  toggleBotFolder(folder)
  await finish()
  toggleBotFolder(readBotFolders()[1]!)
  await finish()
  expect(arrive(moving, 'empty')).toBe(false)
})

it.each([
  { reversal: 'published', expected: false },
  { reversal: 'unshared', expected: true },
  { reversal: 'third click failed', expected: false }
])('uses the last shared click before the move ($reversal)', async ({ reversal, expected }) => {
  const { folder } = mainWindow(false)
  const finish = deferSaves()
  toggleBotFolder(folder)
  const storage = reversal === 'unshared' ? rejectWrites() : localStorage
  toggleBotFolder(folder)
  if (reversal === 'third click failed') {
    toggleBotFolder(folder)
  }
  const moving = captureMove(false, true)
  publishDeparture(moving)
  vi.stubGlobal('localStorage', storage)
  await finish()
  await finish()
  if (reversal === 'third click failed') {
    await finish(true)
  }
  expect(readBotFolders()[0]?.folded).toBe(false)
  expect(arrive(moving, 'empty')).toBe(expected)
  expect(receivingBotFolderOrigins()).toEqual([])
})

it.each([false, true])(
  'keeps the captured fold through a rename after reveal=%s',
  async (reveal) => {
    const { folder } = mainWindow(reveal)
    const finish = deferSaves()
    const moving = captureMove(reveal)
    if (reveal) {
      unfoldBotFolder('runtime:other/reviewer', () => true)
    } else {
      toggleBotFolder(folder)
    }
    await finish()
    const renamed = saveFolders(({ folders, loose }) => ({
      folders: folders.map((item) => ({ ...item, name: 'Renamed' })),
      loose
    }))
    await finish()
    expect(await renamed).toBe(true)
    expect(readBotFolders()[0]?.folded).toBe(!reveal)
    expect(arrive(moving, 'empty')).toBe(reveal)
  }
)

it.each([false, true])(
  'releases an expired departure with a native candidate=%s',
  async (native) => {
    mainWindow(false)
    rejectWrites()
    const moving = captureMove(false, native || undefined)
    publishDeparture(moving)
    for (let sequence = 2; sequence <= 35; sequence++) {
      snapshotBotFolderHandoff(`session:${sequence}:100`, new Set(native ? ['destination'] : []))
    }
    expect(arrive(moving, 'empty')).toBe(false)
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))
    await waitForDeparture()
    expect(receivingBotFolderOrigins()).toEqual([])
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(false)
  }
)

it('uses the saved result when a queued reversal failed and the layout arrives last', async () => {
  mainWindow(false)
  const transfer = 'session:1'
  const preview = { ...captureMove(false, false), botFolderHandoffId: transfer }
  expect(arrive(preview, 'empty')).toBe(false)
  const sender = new BroadcastChannel(`${BOT_FOLDER_KEY}.settled`)
  const observer = new BroadcastChannel(sender.name)
  try {
    const sent = Promise.withResolvers<void>()
    observer.onmessage = () => sent.resolve()
    sender.postMessage({ transfer, pending: [], saved: [['source', true]] })
    await sent.promise
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(false)
    expect(receivingBotFolderOrigins()).toEqual([['source', transfer, false]])

    const oldValue = localStorage.getItem(BOT_FOLDER_KEY)
    const newValue = JSON.stringify(foldedFolders)
    localStorage.setItem(BOT_FOLDER_KEY, newValue)
    window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY, oldValue, newValue }))
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(true)
    expect(receivingBotFolderOrigins()).toEqual([])
  } finally {
    observer.close()
    sender.close()
  }
})

it('ignores a later commit if the captured toggle failed before the move was delivered', async () => {
  const { folder } = mainWindow(false)
  const storage = rejectWrites()
  const finish = deferSaves()
  toggleBotFolder(folder)
  const preview: WindowFolds = {
    collapsedGroups: foldedGroups,
    botChatFolds: {},
    botFolderHandoffId: 'early',
    pendingBotFolderFolds: [['source', true]]
  }
  await finish(true)
  snapshotBotFolderHandoff('early', undefined, workspaces, preview.pendingBotFolderFolds)
  expect(arrive(preview, 'empty')).toBe(false)
  await waitForDeparture()
  const oldValue = storage.getItem(BOT_FOLDER_KEY)
  const newValue = JSON.stringify(foldedFolders)
  storage.setItem(BOT_FOLDER_KEY, newValue)
  window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY, oldValue, newValue }))
  expect(readBotFolderEntryFolded(botKey, 'source')).toBe(false)
})

it('waits for a malformed departure to be repaired without reopening expired ones', () => {
  mainWindow(false)
  const key = `${BOT_FOLDER_KEY}.handoff`
  const transfer = 'session:2'
  const latest = 'session:3'
  localStorage.setItem(
    key,
    JSON.stringify({ sent: [{ transfer, manual: {} }, { transfer: latest }], latest })
  )
  const move = (botFolderHandoffId: string) =>
    arrive({ collapsedGroups: [], botChatFolds: {}, botFolderHandoffId }, 'empty')
  expect(move('session:1')).toBe(false)
  expect(receivingBotFolderOrigins()).toEqual([])
  expect(move(latest)).toBe(false)
  expect(receivingBotFolderOrigins()).toEqual([])
  expect(move(transfer)).toBe(false)
  shareBotFolderFolds(readBotFolders(), new Map(), new Map([['source', true]]))
  snapshotBotFolderHandoff(transfer)
  notifyHandoff()
  expect(readBotFolderEntryFolded(botKey, 'source')).toBe(true)
  expect(receivingBotFolderOrigins()).toEqual([])
})

it('carries the latest click and ignores a superseded save failure', async () => {
  const { folder, handoff, api } = mainWindow(true)
  const finish = deferSaves()
  toggleBotFolder(folder)
  toggleBotFolder(folder)
  expect(arrive(handoff(), 'empty')).toBe(true)
  vi.stubGlobal('api', api)
  toggleBotFolder(folder)
  await finish(true)
  const third = handoff()
  await finish()
  await finish()
  expect(arrive(third, 'empty')).toBe(false)
  expect(readBotFolders()[0]?.folded).toBe(false)
})

it.each([
  { target: 'new', folded: true, override: false },
  { target: 'empty', folded: false, override: false },
  { target: 'empty', folded: true, override: true }
] as const)(
  'reconciles a failed toggle in a $target window when the mirror fails (local override: $override)',
  async ({ target, folded, override }) => {
    const { folder, handoff, api } = mainWindow(folded, 'failed')
    const finish = deferSaves()
    toggleBotFolder(folder)
    const key = `${BOT_FOLDER_KEY}.handoff`
    const beforeMove = localStorage.getItem(key)
    const pending = handoff()
    expect(arrive(pending, target)).toBe(!folded)
    // A pre-move notification can arrive after the recipient already read the departure.
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: beforeMove }))
    if (override) {
      // Pick the temporary value locally, even though the two clicks leave it looking unchanged.
      toggleBotFolder(folder)
      toggleBotFolder(folder)
    }
    const recipient = window.api
    vi.stubGlobal('api', api)
    await finish(true)
    vi.stubGlobal('api', recipient)
    notifyHandoff()
    expect(readBotFolderEntryFolded(botKey, 'source')).toBe(override ? !folded : folded)
    expect(arrive(pending, 'new')).toBe(folded)
  }
)

function moveOutOfMain() {
  const { api, handoff } = mainWindow(false)
  arrive(handoff(), 'empty')
  vi.stubGlobal('api', api)
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  return handoff
}

function returnToMain(
  collapsedGroups: string[],
  botFolderOrigins?: WindowFolds['botFolderOrigins'],
  owners: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }
) {
  setBotHostListing({
    hosts: claims.map(({ hostId }) => ({ hostId, state: 'live' })),
    updateNeeded: []
  })
  for (const { hostId, botId } of claims) {
    publishBots([makeBot({ id: botId, folderWorkspaceId: 'home' })], undefined, hostId)
  }
  applyOwnershipSnapshot({
    ...owners,
    foldsByWindow: { target: { collapsedGroups, botChatFolds: {}, botFolderOrigins } }
  })
}

it('keeps a deferred close out of the departure of an independent arrival', async () => {
  const handoff = moveOutOfMain()
  const finish = startBotFolderReveal(botKey, () => true)
  const away = {
    claims: [{ windowKey: 'target', claims: claims.slice(1) }],
    ownerByWorkspace: { [workspaces[1]!]: 'target' }
  }
  returnToMain(foldedGroups, undefined, away)
  await setImmediate()
  returnToMain([])
  await setImmediate()
  const departure = handoff()
  applyOwnershipSnapshot({ ...away, foldsByWindow: { main: departure } })
  finish(false)
  await setImmediate()
  expect(departure.collapsedGroups).not.toContain('bot-folder:source')
  expect(readBotFolders()[0]?.folded).toBe(true)
})

it.each([true, false])(
  'saves a returned close after renderer loss (pagehide=%s)',
  async (orderly) => {
    moveOutOfMain()
    const folder = { ...foldedFolders.folders[0]!, id: 'reload', folded: false }
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders: [folder], loose: [] }))
    const finish = startBotFolderReveal(botKey, () => true)
    returnToMain([botFolderFoldKey(folder.id)])
    await setImmediate()
    expect(readBotFolders()[0]?.folded).toBe(false)

    if (orderly) {
      window.dispatchEvent(new Event('pagehide'))
    }
    const owner = { claims: [], ownerByWorkspace: {} }
    setWindowOwnershipSnapshot(owner, { hydrated: false })
    const key = `${BOT_FOLDER_KEY}.deferred`
    let recovery: string | null = null
    const commit = deferSaves(() => {
      recovery = sessionStorage.getItem(key)
    })
    applyOwnershipSnapshot(owner)
    expect(recovery).not.toBeNull()
    finish(false)
    await commit()
    expect(readBotFolders()[0]?.folded).toBe(true)
    expect(sessionStorage.getItem(key)).toBeNull()
  }
)

it('resumes an inherited fold when the branch returns before the pop-out receives its release', async () => {
  moveOutOfMain()
  const finish = startBotFolderReveal(botKey, () => true)
  returnToMain(foldedGroups)
  applyOwnershipSnapshot({
    claims: [{ windowKey: 'target', claims }],
    ownerByWorkspace: Object.fromEntries(workspaces.map((ws) => [ws, 'target'])),
    foldsByWindow: { main: { collapsedGroups: [], botChatFolds: {}, botFolderHandoffId: 'out' } }
  })
  returnToMain(foldedGroups, [['source', 'out']])
  expect(readBotFolders()[0]?.folded).toBe(false)
  finish(false)
  await setImmediate()
  expect(readBotFolders()[0]?.folded).toBe(true)
})

it('saves a returning fold after a transient storage write failure without another move', async () => {
  moveOutOfMain()
  rejectWrites(BOT_FOLDER_KEY, 1)
  returnToMain(foldedGroups)
  expect(readBotFolders()[0]?.folded).toBe(false)
  await setImmediate()
  expect(readBotFolders()[0]?.folded).toBe(true)
})

it('carries the returning fold on another move while the first toggle still waits', async () => {
  const { folder, handoff, api } = mainWindow(true)
  const finish = deferSaves()
  toggleBotFolder(folder)
  expect(arrive(handoff(), 'empty')).toBe(false)
  toggleBotFolder(folder)
  const returning = [...useAppStore.getState().collapsedGroups]
  vi.stubGlobal('api', api)
  returnToMain(returning)
  const movingAgain = handoff()
  await finish()
  await finish()
  expect(arrive(movingAgain, 'new')).toBe(true)
  expect(readBotFolders()[0]?.folded).toBe(true)
})

it.each([
  { windowKind: 'main', reason: 'a stale avatar', layout: moved, current: true },
  { windowKind: 'bot', reason: 'a stale avatar', layout: moved, current: true },
  { windowKind: 'main', reason: 'a missing folder', layout: missingSource, current: true },
  { windowKind: 'bot', reason: 'an expired request', layout: foldedFolders, current: false }
])(
  'rejects $reason without changing folds in a $windowKind window',
  ({ windowKind, layout, current }) => {
    const onFailure = vi.fn()
    vi.stubGlobal('api', { ownership: { windowKind }, ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    useAppStore.setState({ collapsedGroups: new Set(foldedGroups) })
    const before = JSON.stringify(layout)
    localStorage.setItem(BOT_FOLDER_KEY, before)

    expect(unfoldBotFolder(botKey, () => current, { id: 'source', onFailure })).toBe(false)
    expect(onFailure).toHaveBeenCalledOnce()
    expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
    expect([...useAppStore.getState().collapsedGroups]).toEqual(foldedGroups)
  }
)

it.each([
  ['another window moves the bot', moved, true],
  ['another window deletes the source', missingSource, true],
  ['the request expires', foldedFolders, false]
] as const)('preserves saved folds if %s before commit', async (_name, next, stillCurrent) => {
  const onFailure = vi.fn()
  const finish = deferSaves()
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))
  let current = true
  expect(unfoldBotFolder(botKey, () => current, { id: 'source', onFailure })).toBe(true)
  current = stillCurrent
  const before = JSON.stringify(next)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  await finish()
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
  expect([...useAppStore.getState().collapsedGroups]).toEqual([])
  expect(onFailure).toHaveBeenCalledOnce()
})

it('reports a failed save without changing the saved fold', async () => {
  const onFailure = vi.fn()
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('unavailable')) } })
  const before = JSON.stringify(foldedFolders)
  localStorage.setItem(BOT_FOLDER_KEY, before)

  expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure })).toBe(true)
  await setImmediate()
  expect(onFailure).toHaveBeenCalledOnce()
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
})

it.each([
  { windowKind: 'main', savedFold: false, localFolds: foldedGroups },
  { windowKind: 'bot', savedFold: true, localFolds: [botFolderFoldKey('destination')] }
])(
  'opens the expected folder in a $windowKind window without cancelling the reveal',
  async ({ windowKind, savedFold, localFolds }) => {
    const onFailure = vi.fn()
    vi.stubGlobal('api', { ownership: { windowKind }, ui: { set: async () => {} } })
    vi.stubGlobal('navigator', {
      locks: { request: async (_: string, run: () => boolean) => run() }
    })
    useAppStore.setState({ collapsedGroups: new Set(foldedGroups) })
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(foldedFolders))

    expect(unfoldBotFolder(botKey, () => true, { id: 'source', onFailure })).toBe(true)
    await setImmediate()
    expect(onFailure).not.toHaveBeenCalled()
    expect(readBotFolders()).toMatchObject([
      { id: 'source', folded: savedFold, keys: [botKey, 'runtime:other/reviewer'] },
      { id: 'destination', folded: true, keys: [] }
    ])
    expect([...useAppStore.getState().collapsedGroups]).toEqual(localFolds)
  }
)
