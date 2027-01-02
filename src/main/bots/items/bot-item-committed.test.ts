import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { parsePluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import type { PluginEventContribution } from '#shared/plugins/contributions/plugin-event-contribution'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { deliverPluginEvent } from '../../plugins/events/plugin-event-delivery'
import type { ValidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import { startPluginWorker } from '../../plugins/workers/parent-process/plugin-host-process'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { ItemReminders } from './bot-item-reminders'
import { areHostBotsEnabled } from '../access/bot-team-policy'
import { runtimeBotItems } from './runtime-bot-items'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.dir
}))

it('forwards committed bot and owner status records only to the scoped worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-item-event-'))
  profile.dir = dir
  const file = join(dir, 'orchestration.db')
  const mailbox = new OrchestrationDb(file)
  const db = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  const workspaceId = folderWorkspaceKey('synthetic-folder')
  const actor = { kind: 'bot', botId: 'test-bot', chatId: 'synthetic-chat' } as const
  const thread = { sessionId: actor.chatId, externalId: 'T123:C123:123.456', createdAt: 1 }
  const slackTeamId = 'T123'
  const records = join(dir, 'records.ndjson')
  const sqlite = join(dir, 'bot-items.sqlite')
  const scopedPlugin = (
    pluginKey: string,
    scope: NonNullable<PluginEventContribution['scope']>
  ): ValidDiscoveredPlugin => {
    const parsed = parsePluginManifest({
      manifestVersion: 2,
      id: pluginKey,
      name: 'Events fixture',
      version: '1.0.0',
      engines: { orca: '>=1.4.312' },
      main: 'index.mjs',
      execution: 'trusted-worker',
      capabilities: [{ kind: 'workspace:read' }],
      contributes: { events: [{ on: 'bot.item.committed', scope }] }
    })
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    return {
      pluginKey,
      rootDir: dir,
      manifest: parsed.manifest,
      consentFingerprint: 'fixture',
      contentHash: null,
      isDev: true
    }
  }
  const scope = { botId: actor.botId, workspaceId, slackTeamId }
  const listener = scopedPlugin('listener', scope)
  const plugins = [
    listener,
    scopedPlugin('other-bot', { ...scope, botId: 'other-bot' }),
    scopedPlugin('other-workspace', { ...scope, workspaceId: 'other-workspace' }),
    scopedPlugin('other-team', { ...scope, slackTeamId: 'T999' })
  ]
  // The fixture implements only the runtime ports used to bind an Item chat to its Slack thread.
  let paused = false
  let roster: Bot[] | undefined
  const host = runtimeBotItems({
    db,
    orchestrationDb: () => mailbox,
    announcedQuestions: { liveDeliveries: () => [], retireDelivery: vi.fn() },
    workRuntime: {
      parts: {
        orchestration: {
          getOrchestrationDb: () => mailbox,
          callOrchestrationWorkerServer: vi.fn(),
          getOrchestrationFleetAgentStatusSnapshot: vi.fn(),
          resolveOrchestrationWorkerServer: vi.fn()
        },
        chatHost: { ensureStructuredAgentSessionHost: vi.fn() },
        host: { getAgentStatusSnapshotFn: vi.fn() },
        agents: { checkTerminalAgentPresence: vi.fn() }
      },
      showManagedTerminalWorkspace: vi.fn(),
      linkStore: () => null
    },
    restingBots: () => [],
    bots: () => [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the publisher only reads the bot identity, folder and Slack installation.
      {
        id: actor.botId,
        paused,
        folderWorkspaceId: 'synthetic-folder',
        slackApps: [{ appId: 'A123', teamId: slackTeamId }]
      } as Bot
    ],
    store: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the event publisher reads only the owning folder record.
      ({
        parts: { bots: { getGoneBots: () => new Set() } },
        getBots: () => roster,
        getFolderWorkspace: () => ({
          externalConversations: [
            {
              source: 'slack',
              ...thread,
              bot: { kind: 'bot', botId: actor.botId },
              agent: 'codex',
              paneKey: 'fixture',
              title: 'PRIVATE THREAD NAME'
            }
          ]
        })
      }) as unknown as RuntimeStore,
    notify: () => {},
    sendMail: async () => true
  })
  let worker: Awaited<ReturnType<typeof startPluginWorker>> | undefined
  try {
    const binding = { workspaceId, ...thread }
    expect(host.threadRemoved('deleted', binding)).toBe(false)
    roster = []
    expect(host.threadRemoved('deleted', binding)).toBe(true)
    const entryPath = join(dir, 'worker.mjs')
    await build({
      entryPoints: ['src/main/plugins/workers/plugin-host-entry.ts'],
      outfile: entryPath,
      bundle: true,
      platform: 'node',
      format: 'esm'
    })
    await writeFile(
      join(dir, 'index.mjs'),
      `
      import { appendFileSync } from 'node:fs'
      import { DatabaseSync } from 'node:sqlite'
      export default function (orca) {
        orca.events.on('bot.item.committed', (event) => {
          const db = new DatabaseSync(${JSON.stringify(sqlite)}, { readOnly: true })
          const row = db.prepare('SELECT item_uid FROM item_events WHERE id = ?').get(event.eventId)
          db.close()
          appendFileSync(${JSON.stringify(records)}, JSON.stringify({ event, visible: row?.item_uid === event.itemId }) + '\\n')
        })
      }
    `
    )
    const start = (plugin: ValidDiscoveredPlugin) =>
      startPluginWorker({
        pluginId: plugin.pluginKey,
        rootDir: dir,
        mainEntry: 'index.mjs',
        entryPath,
        grantedCapabilities: ['workspace:read'],
        executeHostCall: async () => {
          throw new Error('Unexpected host call')
        },
        log: (level, line) => {
          if (level === 'error') {
            console.error(line)
          }
        }
      })
    worker = await start(listener)
    const active = worker
    const activations: string[] = []
    host.publishCommittedTo((payload) =>
      deliverPluginEvent({
        event: 'bot.item.committed',
        payload,
        plugins: () => plugins,
        ensureWorker: async (plugin) => {
          activations.push(plugin.pluginKey)
          return active
        },
        isRuntimeApproved: () => true,
        grantedCapabilities: () => ['workspace:read'],
        logWarning: () => console.warn
      })
    )
    const owner = { kind: 'owner' } as const
    const items = host.store(false)
    const { uid } = await items.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'thread', title: 'PRIVATE THREAD NAME' },
        title: 'PRIVATE TITLE',
        status: 'working',
        links: []
      },
      actor
    )
    await expect(
      items.ownerStatus({ uids: [uid, 'missing'], to: 'waiting', note: 'PRIVATE ROLLBACK' }, owner)
    ).rejects.toThrow('No such item')
    expect((await items.get(uid))?.status).toBe('working')
    let botsEnabled = true
    const wakes: string[] = []
    let checked: (() => void) | undefined
    const native = {
      botId: actor.botId,
      enabled: () => areHostBotsEnabled({ botsEnabled }),
      db: () => mailbox,
      store: db.reminders(file),
      outbox: async () => items,
      resolve: host.threadOf,
      current: async (id: string, event: number) => {
        const item = await items.getForReminder(id, event)
        checked?.()
        return item
      },
      recipient: async () => () => ({ id: actor.botId, name: 'TestBot', sessionId: actor.chatId }),
      turn: async () => null,
      wake: (to: string) => {
        wakes.push(to)
      }
    }
    const queue = new ItemReminders(native)
    host.reminders = queue
    const block = async (note: string, at: number) => {
      const result = await items.ownerStatus({ uids: [uid], to: 'waiting', note }, owner, at)
      return result.items[0]?.eventId ?? null
    }
    paused = true
    const pausedWrite = block('paused', 2)
    paused = false
    await pausedWrite
    expect(activations).toEqual([])
    await queue.drain(1200002)
    expect(wakes).toEqual([])
    expect(await items.pendingReminders(actor.botId)).toEqual([])
    const writing = block('native', 3)
    botsEnabled = false
    const [nativeId, disabled] = await Promise.all([writing, block('disabled', 4)])
    expect(activations).toEqual(['listener'])
    expect(await items.pendingReminders(actor.botId)).toMatchObject([{ eventId: nativeId }])
    await queue.drain(1200003)
    expect(wakes).toEqual([])
    botsEnabled = true
    const resumed = await block('resumed', 5)
    paused = true
    let due = await queue.drain(1200005)
    expect(wakes).toEqual([])
    paused = false
    await Promise.all([queue.drain(due), queue.drain(due)])
    expect(wakes).toEqual([`orca_session_id:${actor.chatId}`])
    expect(
      mailbox.db
        .prepare('SELECT event,delivery,verification FROM item_reminders ORDER BY event')
        .all()
    ).toEqual([
      { event: nativeId, delivery: 'stale', verification: 'pending_verification' },
      { event: resumed, delivery: 'wake_pending', verification: 'pending_verification' }
    ])
    expect(mailbox.db.prepare('SELECT read FROM messages').all()).toEqual([{ read: 0 }])
    for (let i = 1; i <= 4; i++) {
      due = await queue.drain(1200005 + i * 1000000)
    }
    expect(due).toBeUndefined()
    const idle = new Promise<void>((resolve) => {
      checked = resolve
    })
    queue.start(actor.botId, 'unrelated')
    await idle
    checked = undefined
    expect(wakes).toHaveLength(5)
    await items.set(uid, { status: 'working' }, actor)
    await vi.waitFor(() => {
      const row = mailbox.db.prepare('SELECT delivery_contract,read FROM messages').get()
      expect(row).toEqual({ delivery_contract: 'audit_only', read: 0 })
    })
    expect(
      mailbox.db
        .prepare('SELECT delivery,verification FROM item_reminders WHERE event=?')
        .get(resumed)
    ).toEqual({ delivery: 'stale', verification: 'pending_verification' })
    expect(wakes).toHaveLength(5)
    queue.stop()
    host.reminders = new ItemReminders(native)
    botsEnabled = false
    expect(activations).toEqual(['listener'])
    const switching = block('PRIVATE BLOCKER', 5)
    botsEnabled = true
    const [waiting, enabled] = await Promise.all([switching, block('native again', 6)])
    expect(await items.pendingReminders(actor.botId)).toMatchObject([{ eventId: enabled }])
    expect(mailbox.db.prepare('SELECT event FROM item_reminders ORDER BY event').all()).toEqual([
      { event: nativeId },
      { event: resumed },
      { event: enabled }
    ])
    expect(activations).toEqual(['listener', 'listener'])
    host.reminders = new ItemReminders({ ...native, botId: 'other-bot' })
    paused = true
    const pausedPlugin = block('paused plugin', 7)
    paused = false
    const activePlugin = block('active plugin', 8)
    const [, activeId] = await Promise.all([pausedPlugin, activePlugin])
    expect(activations).toHaveLength(3)
    const pausing = block('pausing', 9)
    paused = true
    await pausing
    expect(activations).toHaveLength(3)
    paused = false
    const needsYou = await items.set(
      uid,
      { status: 'needs_you', comment: 'PRIVATE QUESTION' },
      actor,
      10
    )
    await items.comment(uid, 'PRIVATE RELAY RECEIPT', actor)
    const done = await items.ownerStatus(
      { uids: [uid], to: 'done', note: 'PRIVATE DELIVERY' },
      owner,
      20
    )
    await items.ownerStatus({ uids: [uid], to: 'done' }, owner)
    const expected = (eventId: number | null, status: string, occurredAt: number) => ({
      visible: true,
      event: {
        itemId: uid,
        eventId,
        status,
        occurredAt,
        botId: actor.botId,
        workspaceId,
        slack: { teamId: slackTeamId, channelId: 'C123', threadTs: '123.456' }
      }
    })
    expect(activations).toEqual(Array(5).fill('listener'))
    await vi.waitFor(async () => {
      const lines = (await readFile(records, 'utf8')).trim().split('\n')
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        expected(disabled, 'waiting', 4),
        expected(waiting, 'waiting', 5),
        expected(activeId, 'waiting', 8),
        expected(needsYou.eventId, 'needs_you', 10),
        expected(done.items[0]?.eventId ?? null, 'done', 20)
      ])
    })
  } finally {
    await worker?.dispose()
    host.dispose()
    mailbox.close()
    db.dispose()
    closeBotsDbStores()
    await rm(dir, { recursive: true, force: true })
  }
})
