// `bots.items.owner.mark` against the real bot controller: a prune's items read holds back only the bot's other
// mark writes, which land after it in order, never the controller's queue.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../../../runtime/repositories/runtime-project-group-controller'
import { BotController } from '../../../bots/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../../../bots/bot-home'
import type { BotItemStatus } from '../../../../shared/bots/items/bot-items'
import { BotItemWriteRevisions } from '../../../bots/bot-item-write-revisions'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))

const NOW = 1_800_000_000_000
const mark = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.mark')!

type Row = {
  uid: string
  status: BotItemStatus
  snoozedUntil: number | null
  lastActivityAt: number
  othersLastEventId: number
}

let store: Store
let bots: BotController
let reads: PromiseWithResolvers<Row[]>[]
let itemWrites: BotItemWriteRevisions
/** Holds the controller's next bot create inside its queue until released. */
let createGate: Promise<void> | null

function context(): RpcContext {
  const items = {
    markFacts: () => {
      const read = Promise.withResolvers<Row[]>()
      reads.push(read)
      return read.promise
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: { bots, botItems: { store: () => items, itemWrites } }
  } as unknown as RpcContext
}

beforeEach(() => {
  // Snoozes read the clock: a fixed one, with timers left real for the stores.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-profile-'))
  osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-home-'))
  store = createStore()
  reads = []
  itemWrites = new BotItemWriteRevisions()
  createGate = null
  const projectGroups = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn()
  })
  bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: async (input) => {
      await createGate
      return (await projectGroups.createFolderWorkspace(input)).folderWorkspace
    },
    deleteFolderWorkspace: vi.fn(async () => undefined),
    deleteBotAutomations: vi.fn(async () => undefined),
    leaveBotGroups: vi.fn(async () => {}),
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
    filesystem: localBotHomeFilesystem,
    forgetBot: vi.fn()
  })
})

afterEach(async () => {
  vi.useRealTimers()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(osHome.dir, { recursive: true, force: true })
})

it("lets the controller's other writes past a prune's items read, and lands the bot's next mark write after it", async () => {
  const bot = await bots.create({ name: 'Reviewer' })
  const host = context()
  await mark.handler({ botId: bot.id, marks: { x: { unread: 6 } } }, host)
  const landed: string[] = []

  // This window still holds x snoozed and asks to drop its unread; the host's items read is slow.
  const prune = mark.handler({ botId: bot.id, marks: {}, prune: ['x'] }, host).then((result) => {
    landed.push('prune')
    return result
  })
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  // Another device un-snoozes x and marks it unread again meanwhile: its write waits for the prune's.
  const peer = mark.handler({ botId: bot.id, marks: { x: { unread: 8 } } }, host).then(() => {
    landed.push('peer')
  })
  // The bot's other settings, and other bots, don't wait on the read.
  expect((await bots.update(bot.id, { name: 'Scout' })).name).toBe('Scout')
  expect((await bots.create({ name: 'Other' })).name).toBe('Other')
  expect(landed).toEqual([])

  // The read answers as the items were when it began: x snoozed.
  reads[0]!.resolve([
    {
      uid: 'x',
      status: 'needs_you',
      snoozedUntil: NOW + 3_600_000,
      lastActivityAt: NOW,
      othersLastEventId: 6
    }
  ])
  expect(await prune).toEqual({ marks: {} })
  await peer
  expect(landed).toEqual(['prune', 'peer'])
  const saved = store.getBots().find((entry) => entry.id === bot.id)
  expect(saved?.itemActivityMarks).toEqual({ x: { unread: 8 } })
  expect(saved?.name).toBe('Scout')
})

it('keeps an unread the owner made valid again while the prune write waited behind another controller write', async () => {
  const bot = await bots.create({ name: 'Reviewer' })
  const host = context()
  await mark.handler({ botId: bot.id, marks: { x: { unread: 6 } } }, host)
  const prune = mark.handler({ botId: bot.id, marks: {}, prune: ['x'] }, host)
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  // Another bot write holds the controller queue.
  const gate = Promise.withResolvers<void>()
  createGate = gate.promise
  const other = bots.create({ name: 'Other' })
  // The read answers x snoozed, so the prune's bot write queues behind that one...
  reads[0]!.resolve([
    {
      uid: 'x',
      status: 'needs_you',
      snoozedUntil: NOW + 3_600_000,
      lastActivityAt: NOW,
      othersLastEventId: 6
    }
  ])
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(store.getBots().find((entry) => entry.id === bot.id)?.itemActivityMarks).toEqual({
    x: { unread: 6 }
  })
  // ...while the owner un-snoozes x: an item write, with no mark write. Its unread decides the row again.
  itemWrites.sent('ownerSnooze', [{ items: [{ uid: 'x', othersLastEventId: 6 }], until: null }])
  gate.resolve()
  await other
  expect(await prune).toEqual({ marks: { x: { unread: 6 } }, pruneUnverified: true })
  expect(store.getBots().find((entry) => entry.id === bot.id)?.itemActivityMarks).toEqual({
    x: { unread: 6 }
  })
})
