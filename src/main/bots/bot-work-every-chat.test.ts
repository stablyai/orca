import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import SyncDatabase from '../sqlite/sync-database'
import { BotWorkRecord, type BotTurnAddress, type BotWorkWorker } from './bot-work-record'
import { prepareBotWorkerStart } from './bot-work-start'
import { botWorkStoreFile } from './bot-work-ops'
import { BotWorkStore } from './bot-work-store'
import { workerBotWork } from './bot-work-worker.test-fixture'

const BOT = { id: 'bot-1', folderWorkspaceId: 'home-1' }
const HOME = { sessionId: 'home-chat', workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
const ROOM = { sessionId: 'bot-group-member-1', workspaceId: HOME.workspaceId }
const THREAD = { source: 'slack', externalId: 'T1:C1:1.0' } as const
const CHAT_NAMES: Record<string, string> = {
  'home-chat': 'Home',
  'bot-group-member-1': 'Release room'
}

function worker(dispatchId: string): BotWorkWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    title: `work ${dispatchId}`,
    agent: 'claude',
    state: 'working',
    stopped: false,
    startFailed: false,
    host: 'local',
    hostName: null,
    worktreeId: null,
    startedAt: 1,
    settledAt: null
  }
}

describe('the work record across a bot chats', () => {
  const dirs: string[] = []
  const opened: { dispose: () => void }[] = []
  afterEach(() => {
    vi.useRealTimers()
    for (const store of opened.splice(0)) {
      store.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function storePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-chat-'))
    dirs.push(dir)
    return botWorkStoreFile(dir)
  }

  function setup(connectorTurn: BotTurnAddress | null = null) {
    const work = workerBotWork(storePath())
    opened.push(work)
    const store = work.store
    const record = new BotWorkRecord({
      store: () => store,
      workers: async (ids) => new Map(ids.map((id) => [id, worker(id)])),
      workspaces: () => async () => null,
      conversationTitle: (address) =>
        address.source === 'chat' ? (CHAT_NAMES[address.externalId] ?? null) : 'Slack thread',
      turnAddress: async (_sessionId, message) =>
        message.origin === 'connector' ? connectorTurn : null
    })
    const start = async (
      caller: { sessionId: string; workspaceId: string },
      dispatchId: string
    ): Promise<void> => {
      // Awaits the recording itself rather than polling the store against a deadline.
      await prepareBotWorkerStart(
        { bots: { list: () => [BOT] }, botWork: record, hostOf: () => 'local' },
        caller
      )({ taskId: `task-${dispatchId}`, dispatchId })
      expect((await store.liveRows()).some((row) => row.dispatchId === dispatchId)).toBe(true)
    }
    return { store, record, start }
  }

  it('keeps a late close but drops a forgotten address while history metadata is loading', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 100 })
    const { store, start } = setup()
    await start(HOME, 'private')
    const [previous] = await store.liveRows(BOT.id)
    expect(await store.close(previous!, 'stopped', 7)).toBe(true)
    await start(ROOM, 'closing')
    const [live] = await store.liveRows(BOT.id)
    const record = new BotWorkRecord({
      store: () => store,
      workers: async (ids, selection) => {
        if (selection === 'exact') {
          await store.forgetAddress(BOT.id, previous!.address, 8)
          await store.close(live!, 'stopped', 9)
        }
        return new Map(ids.map((id) => [id, worker(id)]))
      },
      workspaces: () => async () => null,
      conversationTitle: () => null,
      turnAddress: async () => null
    })
    const rows = await record.list(BOT.id, true)
    expect(rows.map((item) => item.dispatchId)).toEqual(['closing'])
    expect(rows[0]).toMatchObject({ closedAt: 9, state: 'stopped', pr: null })
  })

  it('does not report closed work past the history limit as live', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 100 })
    const { record, store } = setup()
    for (let i = 0; i < 52; i++) {
      await store.makeCurrent(
        {
          botId: BOT.id,
          address: { source: 'chat', externalId: String(i) },
          taskId: String(i),
          dispatchId: String(i),
          host: 'local'
        },
        i
      )
    }
    const history = store.recentClosedRows
    store.recentClosedRows = async (botId) => {
      const rows = await store.liveRows(botId)
      await store.closeBatch(
        rows.filter((row) => row.dispatchId !== '51').map((ref) => ({ ref, reason: 'stopped' })),
        100
      )
      return history(botId)
    }

    const items = await record.list(BOT.id, true)
    expect(
      items.filter((item) => item.closedAt === undefined).map((item) => item.dispatchId)
    ).toEqual(['51'])
    expect(items.slice(1).map((item) => item.dispatchId)).toEqual(
      Array.from({ length: 50 }, (_, i) => String(50 - i))
    )
  })

  it('recovers a launch after a transient reset read failure without crossing a reset', async () => {
    const turn = { botId: BOT.id, address: THREAD }
    const { record, store } = setup(turn)
    record.handedOver(HOME.sessionId, { origin: 'connector' })
    const readToken = store.resetToken
    store.resetToken = async () => {
      throw new Error('unavailable during preparation')
    }
    const launch = () =>
      prepareBotWorkerStart(
        { bots: { list: () => [BOT] }, botWork: record, hostOf: () => 'local' },
        HOME
      )
    const first = launch()
    const delayed = launch()
    await first({ taskId: 'first', dispatchId: 'recovered' })
    store.resetToken = readToken
    expect((await store.liveRows()).map((row) => row.dispatchId)).toEqual(['recovered'])
    expect(await record.forget(HOME.sessionId)).toBe(true)
    await delayed({ taskId: 'delayed', dispatchId: 'stale' })
    expect(await store.liveRows()).toEqual([])
  })

  it('fences pending launches even when forgetting an empty or already forgotten thread', async () => {
    const turn = { botId: BOT.id, address: THREAD }
    const { record, store, start } = setup(turn)
    record.handedOver(HOME.sessionId, { origin: 'connector' })
    for (const id of ['first', 'repeat']) {
      const delayed = await record.prepareStart(HOME.sessionId, turn)
      expect(await record.forget(HOME.sessionId)).toBe(false)
      await delayed({ taskId: id, dispatchId: id, host: 'local' })
      expect(await store.liveRows()).toEqual([])
      await start(HOME, `fresh-${id}`)
      expect(await record.forget(HOME.sessionId)).toBe(true)
    }
  })

  it('rejects an earlier launch that registers after reset but keeps a later launch', async () => {
    const turn = { botId: BOT.id, address: THREAD }
    const { record, store, start } = setup(turn)
    record.handedOver(HOME.sessionId, { origin: 'connector' })
    await start(HOME, 'current')
    const delayed = prepareBotWorkerStart(
      { bots: { list: () => [BOT] }, botWork: record, hostOf: () => 'local' },
      HOME
    )
    expect(await record.forget(HOME.sessionId)).toBe(true)
    await delayed({ taskId: 'old-task', dispatchId: 'late' })
    await start(HOME, 'fresh')
    expect((await store.liveRows()).map((row) => row.dispatchId)).toEqual(['fresh'])
  })

  it('lists a worker started from the Home chat under that chat, with no reply address', async () => {
    const { store, record, start } = setup()
    record.handedOver(HOME.sessionId, {})
    await start(HOME, 'd-home')

    expect((await store.liveRows('bot-1'))[0]).toMatchObject({
      address: { source: 'chat', externalId: HOME.sessionId },
      askedInApp: true
    })
    expect(await record.list('bot-1')).toMatchObject([
      { dispatchId: 'd-home', source: { source: 'app', title: 'Home' } }
    ])
    // The chat's turn still names no conversation: no follow-up note, nothing to reply to.
    expect(await record.turnNote(HOME.sessionId, {})).toBeNull()
  })

  it('lists a worker started from a group room member chat', async () => {
    const { record, start } = setup()
    await start(ROOM, 'd-room')
    expect(await record.list('bot-1')).toMatchObject([
      { dispatchId: 'd-room', source: { source: 'app', title: 'Release room' } }
    ])
  })

  it('records a connector turn under its thread exactly as before', async () => {
    const turn = { botId: 'bot-1', address: THREAD }
    const { store, record, start } = setup(turn)
    record.handedOver(HOME.sessionId, { origin: 'connector' })
    await start(HOME, 'd-slack')

    expect(await store.liveRows('bot-1')).toMatchObject([
      { address: THREAD, askedInApp: false, current: true, dispatchId: 'd-slack' }
    ])
    expect(await record.list('bot-1')).toMatchObject([
      { source: { source: 'slack', title: 'Slack thread' } }
    ])
    expect(await record.turnNote(HOME.sessionId, { origin: 'connector' })).toContain(
      'dispatch:d-slack'
    )
  })

  // Builds before chat rows read with the same rowOf, whose source list lacks 'chat': this is that
  // path with a source this build lacks. Their writes touch rows by id only (close, replace) or rows
  // rowOf returned (forgetBot), and their schema drops only indexes and other tables.
  it('skips and never touches a row whose source this build does not know', async () => {
    const path = storePath()
    BotWorkStore.open(path).dispose()
    const raw = new SyncDatabase(path)
    raw.exec(`INSERT INTO bot_work (id, bot_id, source, external_id, generation, task_id,
        dispatch_id, host, created_at) VALUES ('later', 'bot-1', 'later-source', 'x', 1, 't', 'd',
        'local', 1)`)
    raw.close()

    const work = workerBotWork(path)
    try {
      const store = work.store
      const record = new BotWorkRecord({
        store: () => store,
        workers: async (ids) => new Map(ids.map((id) => [id, worker(id)])),
        workspaces: () => async () => null,
        conversationTitle: () => null,
        turnAddress: async () => null
      })
      expect(await store.liveRows()).toEqual([])
      await record.forgetBot('bot-1')
    } finally {
      // Closed before the raw read below.
      work.dispose()
    }

    const check = new SyncDatabase(path)
    expect(check.prepare("SELECT closed_at FROM bot_work WHERE id = 'later'").all()).toEqual([
      { closed_at: null }
    ])
    check.close()
  })
})
