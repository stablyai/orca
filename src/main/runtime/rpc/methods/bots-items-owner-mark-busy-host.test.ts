// `bots.items.owner.mark` prunes on the real items host, bots DB worker and bot controller: another bot's item
// writes while a prune waits leave it standing, and a write to an item it read leaves the mark alone.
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
import { BotItemsHost, type BotItemsHostDeps } from '../../../bots/bot-items-runtime'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { BotsDbWorkerClient } from '../../../bots/db-worker/bots-db-worker-client'
import {
  closeBotsDbStores,
  handleBotsDbRequest
} from '../../../bots/db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { ItemWaitEnded } from '../../../../shared/automations/item-wait-events'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => testState.dir
}))
vi.mock('../../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const OWNER = { kind: 'owner' } as const
const mark = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.mark')!

let store: Store
let bots: BotController
let client: BotsDbWorkerClient
let host: BotItemsHost
/** Holds the controller's next bot create inside its queue until released. */
let createGate: Promise<void> | null
let held = 0

function context(): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: { bots, botItems: host }
  } as unknown as RpcContext
}

function items(): BotItemsRemote {
  return host.store()
}

async function addItem(botId: string, title: string): Promise<string> {
  const actor = { kind: 'bot', botId, chatId: `${botId}-chat` } as const
  const source = { kind: 'chat', title: null } as const
  const added = await items().add(
    { ownerBotId: botId, chatId: actor.chatId, source, title, status: 'working', links: [] },
    actor
  )
  return added.uid
}

/** The newest event on the item by anyone but the owner, as a snooze names it. */
async function othersLast(botId: string, uid: string): Promise<number> {
  const [row] = await items().markFacts(botId, [uid])
  return row!.othersLastEventId
}

/**
 * Starts a prune of `uid`'s mark for `botId`, holds its bot write in the controller's queue once its items read
 * has answered, runs `meanwhile`, then lets the write land.
 */
async function pruneAround(botId: string, uid: string, meanwhile: () => Promise<unknown>) {
  const markFacts = vi.spyOn(items(), 'markFacts')
  const gate = Promise.withResolvers<void>()
  createGate = gate.promise
  held += 1
  const other = bots.create({ name: `Queue holder ${held}` })
  const prune = mark.handler({ botId, marks: {}, prune: [uid] }, context())
  await vi.waitFor(() => expect(markFacts).toHaveBeenCalledOnce())
  await markFacts.mock.results[0]!.value
  await meanwhile()
  gate.resolve()
  await other
  markFacts.mockRestore()
  return prune
}

function savedMarks(botId: string) {
  return store.getBots().find((bot) => bot.id === botId)?.itemActivityMarks
}

beforeEach(() => {
  // Snoozes read the clock: a fixed one, with timers left real for the stores.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-profile-'))
  osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-home-'))
  store = createStore()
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
  client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: item writes and mark prunes reach only the store, bots and notices.
  host = new BotItemsHost({
    workRuntime: { getOrchestrationDb: () => null },
    db: client,
    bots: () => store.getBots(),
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async () => true
  } as unknown as BotItemsHostDeps)
})

afterEach(async () => {
  host.dispose()
  client.dispose()
  closeBotsDbStores()
  vi.useRealTimers()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(osHome.dir, { recursive: true, force: true })
})

it("prunes one bot's marks while another bot's items are written throughout", async () => {
  const busy = await bots.create({ name: 'Busy' })
  const quiet = await bots.create({ name: 'Quiet' })
  const done = await addItem(quiet.id, 'Shipped')
  await items().ownerStatus({ uids: [done], to: 'done' }, OWNER)
  await mark.handler({ botId: quiet.id, marks: { [done]: { unread: 1 } } }, context())
  const first = await addItem(busy.id, 'Busy 1')
  const second = await addItem(busy.id, 'Busy 2')
  const third = await addItem(busy.id, 'Busy 3')

  // The busy bot's items change in every way an item can while the quiet bot's prune waits on its bot write.
  const result = await pruneAround(quiet.id, done, async () => {
    const actor = { kind: 'bot', botId: busy.id, chatId: `${busy.id}-chat` } as const
    await addItem(busy.id, 'Busy 4')
    await items().comment(first, 'progress', actor)
    await items().set(second, { title: 'Renamed' }, actor)
    await items().ownerStatus({ uids: [first], to: 'needs_you' }, OWNER)
    await items().ownerSnooze(
      {
        items: [{ uid: first, othersLastEventId: await othersLast(busy.id, first) }],
        until: NOW + HOUR
      },
      OWNER
    )
    await items().ownerComment(second, 'looks good', OWNER)
    await items().close(third, 'done', undefined, actor)
    await items().reassign(second, { kind: 'owner' }, OWNER)
  })

  expect(result).toEqual({ marks: {} })
  expect(savedMarks(quiet.id)).toEqual({})
})

type SameItemWrite = {
  name: string
  /** The item as the prune reads it, owned by the pruning bot or, for a reassign in, another one. */
  setup: (uid: string, owner: string) => Promise<void>
  write: (uid: string, pruning: string) => Promise<unknown>
  ownedBy: 'pruning' | 'other'
}

const SAME_ITEM_WRITES: SameItemWrite[] = [
  {
    name: 'an unsnooze',
    ownedBy: 'pruning',
    setup: async (uid, owner) => {
      await items().ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER)
      const othersLastEventId = await othersLast(owner, uid)
      await items().ownerSnooze({ items: [{ uid, othersLastEventId }], until: NOW + HOUR }, OWNER)
    },
    // Bringing an item back checks no event against the view.
    write: (uid) =>
      items().ownerSnooze({ items: [{ uid, othersLastEventId: 0 }], until: null }, OWNER)
  },
  {
    name: 'a move back to Needs you',
    ownedBy: 'pruning',
    setup: async (uid) => {
      await items().ownerStatus({ uids: [uid], to: 'done' }, OWNER)
    },
    write: (uid) => items().ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER)
  },
  {
    name: "the owner's comment",
    ownedBy: 'pruning',
    setup: async (uid) => {
      await items().ownerStatus({ uids: [uid], to: 'done' }, OWNER)
    },
    write: (uid) => items().ownerComment(uid, 'one more thing', OWNER)
  },
  {
    name: "the bot's comment",
    ownedBy: 'pruning',
    setup: async (uid) => {
      await items().ownerStatus({ uids: [uid], to: 'done' }, OWNER)
    },
    write: (uid, pruning) =>
      items().comment(uid, 'reopening soon', {
        kind: 'bot',
        botId: pruning,
        chatId: `${pruning}-chat`
      })
  },
  {
    name: 'a reassign to another bot',
    ownedBy: 'pruning',
    setup: async (uid) => {
      await items().ownerStatus({ uids: [uid], to: 'waiting', note: 'CI' }, OWNER)
    },
    write: (uid) =>
      items().reassign(uid, { kind: 'bot', botId: 'elsewhere', name: 'Elsewhere' }, OWNER)
  },
  {
    name: 'a reassign in from another bot',
    ownedBy: 'other',
    setup: async (uid) => {
      await items().ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER)
    },
    write: (uid, pruning) =>
      items().reassign(uid, { kind: 'bot', botId: pruning, name: 'Pruning' }, OWNER)
  }
]

it.each(SAME_ITEM_WRITES)(
  'keeps the mark, unverified, when $name lands on the read item while the prune waits',
  async ({ setup, write, ownedBy }) => {
    const pruning = await bots.create({ name: 'Pruning' })
    const other = await bots.create({ name: 'Other' })
    const owner = ownedBy === 'pruning' ? pruning.id : other.id
    const uid = await addItem(owner, 'Watched')
    await setup(uid, owner)
    await mark.handler({ botId: pruning.id, marks: { [uid]: { unread: 1 } } }, context())

    const result = await pruneAround(pruning.id, uid, () => write(uid, pruning.id))

    expect(result).toEqual({ marks: { [uid]: { unread: 1 } }, pruneUnverified: true })
    expect(savedMarks(pruning.id)).toEqual({ [uid]: { unread: 1 } })
  }
)

it('drops the same mark once nothing wrote its item while the prune waited', async () => {
  const pruning = await bots.create({ name: 'Pruning' })
  const uid = await addItem(pruning.id, 'Watched')
  await items().ownerStatus({ uids: [uid], to: 'done' }, OWNER)
  await mark.handler({ botId: pruning.id, marks: { [uid]: { unread: 1 } } }, context())

  expect(await pruneAround(pruning.id, uid, async () => {})).toEqual({ marks: {} })
})

it('leaves no read standing across a write that names no item', async () => {
  const pruning = await bots.create({ name: 'Pruning' })
  const uid = await addItem(pruning.id, 'Watched')
  await items().ownerStatus({ uids: [uid], to: 'done' }, OWNER)
  await mark.handler({ botId: pruning.id, marks: { [uid]: { unread: 1 } } }, context())

  const ended: ItemWaitEnded = {
    id: 'automation-1',
    name: 'Nightly',
    ending: { kind: 'cancelled', at: NOW }
  }
  expect(await pruneAround(pruning.id, uid, () => items().waitEnded(ended))).toMatchObject({
    pruneUnverified: true
  })
  expect(await pruneAround(pruning.id, uid, async () => host.itemWrites.closed())).toMatchObject({
    pruneUnverified: true
  })
})
