import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from '../db-worker/bots-db-worker-protocol'
import { botMoveNewRowIds } from './bot-move-row-ids'
import type { BotMoveItemRows } from './bot-move-rows'

const REKEY = { ids: { old: 'new' }, fallbackChatId: 'chat', ownerBotId: 'old' }

function rows(extra: Record<string, unknown> = {}): BotMoveItemRows {
  return {
    items: [
      {
        uid: 'a',
        number: 1,
        owner_bot_id: 'old',
        chat_id: 'c',
        source: '{}',
        title: 't',
        status: 'planned',
        version: 1,
        last_event_id: 0,
        last_activity_at: 1,
        created_at: 1,
        updated_at: 1,
        ...extra
      }
    ],
    links: [],
    events: []
  }
}

let folder: string
let client: BotsDbWorkerClient

afterEach(() => {
  client.dispose()
  closeBotsDbStores()
  rmSync(folder, { recursive: true, force: true })
})

/** The real stores behind the worker boundary; `lose` drops the answer to a write that landed. */
function worker() {
  folder = mkdtempSync(join(tmpdir(), 'bot-move-rows-worker-'))
  const control = { lose: false }
  const transport = inProcessWorker((request: BotsDbWorkerRequest) => {
    const answer = handleBotsDbRequest(request)
    return control.lose && request.store === 'items' && request.op === 'importMoveRows'
      ? new Promise(() => {})
      : answer
  })
  client = new BotsDbWorkerClient(transport.factory, 300)
  const itemsPath = join(folder, 'bot-items.sqlite')
  return {
    control,
    items: client.items(itemsPath),
    work: client.work(join(folder, 'bot-work.sqlite')),
    movedItems: () => {
      const db = new SyncDatabase(itemsPath)
      try {
        return Number(
          db.prepare("SELECT COUNT(*) AS n FROM items WHERE owner_bot_id = 'new'").get()?.n
        )
      } finally {
        db.close()
      }
    }
  }
}

describe('a move’s row import through the bots DB worker', () => {
  it('takes back an import whose answer was lost after it landed, by its recorded ids', async () => {
    const w = worker()
    const itemRows = rows()
    const newIds = botMoveNewRowIds(itemRows.items, [])
    const rekey = { ...REKEY, newIds }
    w.control.lose = true
    await expect(w.items.importMoveRows(itemRows, rekey)).rejects.toThrow()
    // It did land: a plain retry would have doubled it.
    expect(w.movedItems()).toBe(1)
    w.control.lose = false
    await w.items.dropMoveRows(Object.values(newIds))
    expect(w.movedItems()).toBe(0)
    // Taking back twice is harmless, and the import then runs clean.
    await w.items.dropMoveRows(Object.values(newIds))
    await w.items.importMoveRows(itemRows, {
      ...REKEY,
      newIds: botMoveNewRowIds(itemRows.items, [])
    })
    expect(w.movedItems()).toBe(1)
  })
})
