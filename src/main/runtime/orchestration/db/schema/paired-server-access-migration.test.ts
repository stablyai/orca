import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { forgetServerRoute, listPairedServerAccess } from '../federation/paired-server-asks-store'
import { pairedServerPullParams } from '../../federation/paired-server-asks/paired-server-asks-loop'
import { makeTestBot } from '../../../../bots/bot.test-fixture'

// A v52 database from a build with per-agent allowances, opened by this one.
describe('the v53 paired server switch migration', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-access-'))
    path = join(dir, 'orchestration.db')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** Returns the old tables' rows as seeded. */
  function seedV52(): unknown[] {
    const db = new OrchestrationDb(path)
    db.db.exec(`
      INSERT INTO paired_server_allowances (server_key, bot_id, environment_id, always, created_at)
        VALUES ('S_allowed', 'a', 'env_old', 1, '2026-01-01 00:00:00'),
               ('S_allowed', 'c', 'env_allowed', 1, '2026-02-01 00:00:00'),
               ('S_removed', 'a', 'env_removed', 0, '2026-01-01 00:00:00');
      INSERT INTO paired_server_introductions (server_key, root_session, bot_id, environment_id)
        VALUES ('S_intro', 'orca_session_id:chat', 'a', 'env_intro');
      INSERT INTO paired_server_asks
          (message_id, conversation_id, server_key, environment_id, root_session, bot_id, payload, state)
        VALUES ('m_allowed', 'c1', 'S_allowed', 'env_allowed', 'r', 'b', '{}', 'card'),
               ('m_fresh', 'c2', 'S_fresh', 'env_fresh', 'r', 'b', '{}', 'card');
      DELETE FROM paired_server_access;
    `)
    db.db.pragma('user_version = 52')
    const seeded = oldRows(db)
    db.close()
    return seeded
  }

  function oldRows(db: OrchestrationDb): unknown[] {
    return [
      db.db.prepare('SELECT * FROM paired_server_allowances ORDER BY server_key, bot_id').all(),
      db.db.prepare('SELECT * FROM paired_server_introductions').all()
    ]
  }

  function open<T>(read: (db: OrchestrationDb) => T): T {
    const db = new OrchestrationDb(path)
    try {
      return read(db)
    } finally {
      db.close()
    }
  }

  const askStates = (db: OrchestrationDb) =>
    db.db.prepare('SELECT message_id, state FROM paired_server_asks ORDER BY message_id').all()

  it('turns on only a server some agent always allowed, once, and keeps the old rows readable', () => {
    const before = seedV52()

    open((db) => {
      expect(db.db.pragma('user_version', { simple: true })).toBe(53)
      expect(listPairedServerAccess(db)).toEqual([
        { serverKey: 'S_allowed', environmentId: 'env_allowed', state: 'allowed' }
      ])
      // Its waiting ask goes in with no prompt; another server's keeps waiting for a person.
      expect(askStates(db)).toEqual([
        { message_id: 'm_allowed', state: 'admit' },
        { message_id: 'm_fresh', state: 'card' }
      ])
      expect(oldRows(db)).toEqual(before)
    })

    // Reopening changes nothing.
    open((db) => {
      expect(listPairedServerAccess(db)).toHaveLength(1)
      expect(oldRows(db)).toEqual(before)
    })

    // Unpaired, then reopened: the old allowance never turns it back on.
    open((db) => forgetServerRoute(db, 'env_allowed'))
    open((db) => {
      expect(listPairedServerAccess(db)).toEqual([])
      expect(oldRows(db)).toEqual(before)
    })
  })

  it('leaves a removed, introduced-only or never-allowed server off, naming no agent to it', () => {
    seedV52()
    open((db) => {
      const bots = [makeTestBot({ id: 'a', name: 'A' })]
      for (const serverKey of ['S_removed', 'S_intro', 'S_fresh']) {
        const params = pairedServerPullParams(
          { bots: { enabled: () => true, list: () => bots } },
          db,
          {
            environmentId: `env_${serverKey}`,
            serverName: serverKey,
            serverKey,
            pairing: 'fp',
            wire: { session: 's', installationId: 'install_a', name: 'Mac' }
          }
        )
        expect(params.clientAsks?.bots).toEqual([])
      }
      expect(listPairedServerAccess(db).map((row) => row.serverKey)).toEqual(['S_allowed'])
    })
  })
})
