// A host for read-state tests: the real items store behind the real bots DB worker client (run in process), the
// real item-write generation, the real BotController queue and the real owner methods, reached the way a
// window's call is: through the runtime's RPC dispatcher.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BotSchema } from '../../../../shared/bots/bot-record-schemas'
import { BotController } from '../../../bots/bot-controller'
import type { BotHomeFilesystem } from '../../../bots/bot-home'
import { trackDispatchLinks } from '../../../bots/bot-item-dispatch-link-refs'
import { BotItemReadEdits } from '../../../bots/bot-item-read-edit'
import { BotItemWriteRevisions } from '../../../bots/bot-item-write-revisions'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { BotsDbWorkerClient } from '../../../bots/db-worker/bots-db-worker-client'
import {
  closeBotsDbStores,
  handleBotsDbRequest
} from '../../../bots/db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import SyncDatabase from '../../../sqlite/sync-database'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

export const BOT_ID = 'b1'
export const ACTOR: BotItemBotActor = {
  kind: 'bot',
  botId: BOT_ID,
  chatId: 'c1'
}
export const DAY_MS = 24 * 60 * 60_000

export type ReadStateReply = {
  seenEventId: string
  marks: Record<string, unknown>
}

function botRecord(): Bot {
  return {
    id: BOT_ID,
    name: 'Eng',
    hostId: 'local',
    folder: 'eng',
    folderWorkspaceId: 'fw-eng',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true
    },
    members: [],
    slack: null,
    slackApps: [],
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

export type ReadStateHost = {
  remote: BotItemsRemote
  writes: BotItemWriteRevisions
  /** Sends a write whose items are not known until the worker runs it: every snapshot read before it is stale. */
  unsettle: () => void
  reads: BotItemReadEdits
  controller: BotController
  bot: () => Bot
  /** Writes the bot record as an older build or another device left it, without an edit. */
  seedBot: (patch: Partial<Bot>) => void
  /** The profile edits read against; a test switches it to stand for a profile switch. */
  profile: { value: string }
  /** Runs before each snapshot read reaches the store: the point a test holds a slow read at. */
  beforeSnapshot: { run: (() => Promise<void> | void) | null }
  /** Snapshot reads sent to the store, and those it has answered, a late one included. */
  snapshots: () => number
  answeredSnapshots: () => number
  /** Every `itemsSeen` the bot was saved with, in order. */
  savedCursors: number[]
  /** Bots notices: one per saved bot. */
  notices: () => number
  /** Runs inside each bot update before its edit, after the update read the bot's home. */
  beforeEdit: { run: (() => Promise<void> | void) | null }
  /** With a home: runs inside each bot update after its edit, as the update writes the home, before the save. */
  beforeHomeWrite: { run: (() => Promise<void> | void) | null }
  opened: (params: Record<string, unknown>) => Promise<ReadStateReply>
  mark: (params: Record<string, unknown>) => Promise<ReadStateReply>
  /** The same calls from a teammate's desktop (`teammate`: their Orca account), on the bot shared with them. */
  as: (teammate: string) => Pick<ReadStateHost, 'opened' | 'mark'>
  /** Items in Needs you, oldest first, each with its newest event by anyone but the owner. */
  needsYou: (count: number, at?: number) => Promise<{ uid: string; ol: number }[]>
  latest: () => Promise<number>
  /** A row as an older release left it, written straight to the items file. */
  sql: (statement: string, ...args: (string | number)[]) => void
  dispose: () => void
}

export function openReadStateHost(options: { home?: boolean } = {}): ReadStateHost {
  const dir = mkdtempSync(join(tmpdir(), 'bot-item-read-state-'))
  const file = join(dir, 'bot-items.sqlite')
  const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  const writes = new BotItemWriteRevisions()
  const { remote } = trackDispatchLinks((around) => client.items(file, around), writes)
  let direct: SyncDatabase | null = null
  const records = [botRecord()]
  const savedCursors: number[] = []
  const notify = vi.fn()
  const beforeEdit: ReadStateHost['beforeEdit'] = { run: null }
  const beforeHomeWrite: ReadStateHost['beforeHomeWrite'] = { run: null }
  // The bot's home as files, when it has one: an update then rewrites it between its edit and its save.
  const homeFiles = new Map<string, string>()
  if (options.home) {
    const { id, name, agent, members, avatar } = botRecord()
    homeFiles.set(
      join('bots', 'eng', 'bot.json'),
      JSON.stringify({ id, name, agent, members, avatar })
    )
  }
  const beforeSnapshot: ReadStateHost['beforeSnapshot'] = { run: null }
  const profile = { value: '/profiles/a' }
  let snapshots = 0
  let answeredSnapshots = 0
  const store = {
    getBots: () => records,
    // Saved as the bots file keeps it: through JSON and the record schema, as a restart reads it back.
    saveBot: (bot: Bot) => {
      records[0] = BotSchema.parse(JSON.parse(JSON.stringify(bot)))
      savedCursors.push(bot.itemsSeen ?? 0)
    },
    removeBot: vi.fn(),
    getProjectGroups: () => [],
    createProjectGroup: vi.fn(),
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: vi.fn(),
    getSettings: () => ({})
  }
  const never = vi.fn()
  const filesystem: BotHomeFilesystem = {
    // The update's home read: the point a test holds a queued edit at.
    readText: async (path) => {
      await beforeEdit.run?.()
      return homeFiles.get(path) ?? null
    },
    readBytes: never,
    listNames: never,
    statFile: vi.fn().mockResolvedValue(null),
    writeBytes: never,
    replaceBytes: never,
    writeText: async (path, text, write) => {
      if (write?.exclusive && homeFiles.has(path)) {
        return false
      }
      homeFiles.set(path, text)
      return true
    },
    replaceText: never,
    reserveDirectory: never,
    // The home write's first step.
    makeDirectory: async () => {
      await beforeHomeWrite.run?.()
    },
    removeTree: never
  }
  const bots = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: update reads only the bot-store methods above.
    getStore: () => store as unknown as RuntimeStore,
    filesystem,
    botsRoot: () => 'bots',
    slackIconsRoot: () => 'slack-icons',
    notifyBotsWritten: notify,
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(),
    deleteBotAutomations: vi.fn()
  })
  const reads = new BotItemReadEdits({
    snapshot: async (botId, viewer) => {
      snapshots += 1
      await beforeSnapshot.run?.()
      const snapshot =
        viewer === undefined
          ? await remote.needsYouSnapshot(botId)
          : await remote.needsYouSnapshot(botId, viewer)
      answeredSnapshots += 1
      return snapshot
    },
    writes,
    profile: () => profile.value,
    update: (botId, edit, guard) => bots.update(botId, edit, guard)
  })
  const runtime = { getRuntimeId: () => 'host', bots, botItems: { store: () => remote, reads } }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a bots.items.owner call reads only the runtime id, the bots controller and these item fields.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: BOT_ITEMS_OWNER_METHODS
  })
  let requests = 0
  const call = async (
    method: string,
    params: Record<string, unknown>,
    teammate?: string
  ): Promise<ReadStateReply> => {
    requests += 1
    const response = await dispatcher.dispatch(
      { id: `read-${requests}`, authToken: 'test', method, params },
      // The owner's window, not an agent's CLI; or a teammate's desktop on the shared bot.
      teammate === undefined
        ? { clientKind: 'runtime' }
        : {
            clientKind: 'runtime',
            pairedDeviceId: `${teammate}-desk`,
            callerScope: {
              kind: 'bot-share',
              botId: BOT_ID,
              accountId: teammate,
              workspaceTier: true
            }
          }
    )
    if (!response.ok) {
      throw Object.assign(new Error(response.error.message), { code: response.error.code })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both read-state methods answer this shape.
    return response.result as ReadStateReply
  }
  return {
    remote,
    writes,
    unsettle: () => writes.sent('waitEnded'),
    reads,
    controller: bots,
    bot: () => records[0],
    seedBot: (patch) => {
      records[0] = { ...records[0], ...patch }
    },
    profile,
    beforeSnapshot,
    snapshots: () => snapshots,
    answeredSnapshots: () => answeredSnapshots,
    savedCursors,
    notices: () => notify.mock.calls.length,
    beforeEdit,
    beforeHomeWrite,
    opened: (params) => call('bots.items.owner.opened', { botId: BOT_ID, ...params }),
    mark: (params) => call('bots.items.owner.mark', { botId: BOT_ID, ...params }),
    as: (teammate) => ({
      opened: (params) => call('bots.items.owner.opened', { botId: BOT_ID, ...params }, teammate),
      mark: (params) => call('bots.items.owner.mark', { botId: BOT_ID, ...params }, teammate)
    }),
    needsYou: async (count, at) => {
      const uids: string[] = []
      for (let index = 0; index < count; index++) {
        const { uid } = await remote.add(
          {
            ownerBotId: BOT_ID,
            chatId: ACTOR.chatId,
            source: { kind: 'chat', title: null },
            title: `Ask ${index}`,
            status: 'working',
            links: []
          },
          ACTOR,
          at
        )
        await remote.set(uid, { status: 'needs_you' }, ACTOR, at)
        uids.push(uid)
      }
      const ol = new Map(
        (await remote.needsYouSnapshot(BOT_ID)).rows.map((row) => [row.uid, row.othersLastEventId])
      )
      return uids.map((uid) => ({ uid, ol: ol.get(uid)! }))
    },
    latest: async () => (await remote.needsYouSnapshot(BOT_ID)).latest,
    sql: (statement, ...args) => {
      direct ??= new SyncDatabase(file)
      direct.prepare(statement).run(...args)
    },
    dispose: () => {
      direct?.close()
      reads.stop()
      client.dispose()
      closeBotsDbStores()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** A gate a held edit waits at; `entered` resolves once an edit reached it. */
export function editGate() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  return {
    entered: entered.promise,
    release: () => release.resolve(),
    wait: async () => {
      entered.resolve()
      await release.promise
    }
  }
}
