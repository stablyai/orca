import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../orchestration-db'
import {
  forgetServerRoute,
  getPairedServerAccess,
  listPairedServerAccess,
  listPairedServerPrompts,
  setPairedServerAccess
} from '../federation/paired-server-asks-store'
import { importPairedServerItem } from '../../federation/paired-server-asks/paired-server-ask-import'
import { pairedServerPullParams } from '../../federation/paired-server-asks/paired-server-asks-loop'
import type { PairedServerAsks } from '../../federation/paired-server-asks/paired-server-asks-pull'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'

// A database from a build with per-agent allowances, opened by this one.
describe('migrating per-agent allowances from an older build to per-computer switches', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-paired-server-access-'))
    path = join(dir, 'orchestration.db')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function oldRows(db: OrchestrationDb): unknown[] {
    return [
      db.db.prepare('SELECT * FROM paired_server_allowances ORDER BY server_key, bot_id').all(),
      db.db.prepare('SELECT * FROM paired_server_introductions ORDER BY server_key, bot_id').all()
    ]
  }

  /** Seeds a database as an older build left it (before the per-computer switch migration ran). */
  function seedPreMigration(
    setup: string | ((db: OrchestrationDb) => void),
    userVersion = 52
  ): unknown[] {
    const db = new OrchestrationDb(path)
    if (typeof setup === 'string') {
      db.db.exec(setup)
    } else {
      setup(db)
    }
    db.db.exec(`
      DROP TABLE paired_server_access;
      DROP TABLE paired_server_access_migration;
    `)
    db.db.pragma(`user_version = ${userVersion}`)
    const seeded = oldRows(db)
    db.close()
    return seeded
  }

  async function open<T>(read: (db: OrchestrationDb) => T | Promise<T>): Promise<T> {
    const db = new OrchestrationDb(path)
    try {
      return await read(db)
    } finally {
      db.close()
    }
  }

  const askStates = (db: OrchestrationDb) =>
    db.db.prepare('SELECT message_id, state FROM paired_server_asks ORDER BY message_id').all()

  const asksFor = (serverKey: string, environmentId: string): PairedServerAsks => ({
    environmentId,
    serverName: serverKey,
    serverKey,
    pairing: `fp_${serverKey}`,
    wire: { session: `s_${serverKey}`, installationId: 'install_a', name: 'Mac' }
  })

  function makeRuntime(db: OrchestrationDb): OrcaRuntimeService {
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Mac')
    vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([
      makeTestBot({ id: 'a', name: 'A' }),
      makeTestBot({ id: 'b', name: 'B' })
    ])
    runtime.parts.crew.setOrchestrationDb(db)
    return runtime
  }

  async function importFirstMessage(
    runtime: OrcaRuntimeService,
    db: OrchestrationDb,
    serverKey: string,
    environmentId: string,
    index: number
  ) {
    const suffix = String(index).padStart(12, '0')
    return importPairedServerItem(runtime, db, asksFor(serverKey, environmentId), {
      conversationId: `peerconv_${suffix}`,
      messageId: `msg_${serverKey}_${index}`,
      kind: 'client_ask',
      payload: JSON.stringify({
        to: 'bot:B',
        senderLabel: 'Ranger',
        subject: 'Hello',
        type: 'question',
        rootSession: 'orca_session_id:ranger'
      })
    })
  }

  it('carries over an Always grant on one agent: that computer starts on and its first message goes in without a prompt, while another stays off', async () => {
    const before = seedPreMigration(`
      INSERT INTO paired_server_allowances (server_key, bot_id, environment_id, always, created_at)
        VALUES ('S_allowed', 'a', 'env_old', 1, '2026-01-01 00:00:00'),
               ('S_allowed', 'c', 'env_allowed', 1, '2026-02-01 00:00:00');
      INSERT INTO paired_server_asks
          (message_id, conversation_id, server_key, environment_id, root_session, bot_id, payload, state)
        VALUES ('m_allowed', 'c1', 'S_allowed', 'env_allowed', 'r', 'b', '{}', 'card'),
               ('m_other', 'c2', 'S_other', 'env_other', 'r', 'b', '{}', 'card');
    `)

    await open(async (db) => {
      expect(listPairedServerAccess(db)).toEqual([
        { serverKey: 'S_allowed', environmentId: 'env_allowed', state: 'allowed' }
      ])
      expect(
        db.db.prepare('SELECT id FROM paired_server_access_migration WHERE id = 1').get()
      ).toEqual({ id: 1 })
      // Waiting ask from the allowed computer is admitted; the other computer's still waits.
      expect(askStates(db)).toEqual([
        { message_id: 'm_allowed', state: 'admit' },
        { message_id: 'm_other', state: 'card' }
      ])

      const runtime = makeRuntime(db)
      expect(
        pairedServerPullParams(runtime, db, asksFor('S_allowed', 'env_allowed')).clientAsks?.bots
      ).toEqual([
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' }
      ])
      expect(
        pairedServerPullParams(runtime, db, asksFor('S_other', 'env_other')).clientAsks?.bots
      ).toEqual([])

      // First message from the allowed computer goes in with no prompt; the unallowed one asks once.
      expect(await importFirstMessage(runtime, db, 'S_allowed', 'env_allowed', 1)).toEqual({
        card: false
      })
      expect(await importFirstMessage(runtime, db, 'S_other', 'env_other', 2)).toEqual({
        card: true
      })
      expect(
        db.db
          .prepare(
            "SELECT message_id, state FROM paired_server_asks WHERE message_id LIKE 'msg_%' ORDER BY message_id"
          )
          .all()
      ).toEqual([
        { message_id: 'msg_S_allowed_1', state: 'admit' },
        { message_id: 'msg_S_other_2', state: 'card' }
      ])
      expect(oldRows(db)).toEqual(before)
    })
  })

  it('leaves computers with only Allow once, Deny, removed allowances, introductions, or no grant off with one prompt', async () => {
    // Allow once left an admitted conversation with no paired_server_allowances row;
    // Deny left a declined relay item with no paired_server_allowances row;
    // removed allowance has always = 0; introduction has only paired_server_introductions.
    seedPreMigration((db) => {
      db.db.exec(`
        INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint, environment_id)
          VALUES ('peerconv_000000000100', 'peer', 'fp_S_once', 'env_once'),
                 ('peerconv_000000000101', 'peer', 'fp_S_denied', 'env_denied');
        INSERT INTO paired_server_allowances (server_key, bot_id, environment_id, always, created_at)
          VALUES ('S_removed', 'a', 'env_removed', 0, '2026-01-01 00:00:00');
        INSERT INTO paired_server_introductions (server_key, root_session, bot_id, environment_id)
          VALUES ('S_intro', 'orca_session_id:chat', 'a', 'env_intro');
      `)
      db.relayQueue.enqueueFederationRelay({
        dispatchId: 'peerconv_000000000101',
        direction: 'to_home',
        messageId: 'm_prev_declined',
        kind: 'client_reply',
        payload: '{}'
      })
    })

    await open(async (db) => {
      expect(listPairedServerAccess(db)).toEqual([])
      const runtime = makeRuntime(db)
      const cases = [
        ['S_once', 'env_once'],
        ['S_denied', 'env_denied'],
        ['S_removed', 'env_removed'],
        ['S_intro', 'env_intro'],
        ['S_fresh', 'env_fresh']
      ] as const
      for (const [index, [serverKey, environmentId]] of cases.entries()) {
        expect(
          pairedServerPullParams(runtime, db, asksFor(serverKey, environmentId)).clientAsks?.bots
        ).toEqual([])
        expect(await importFirstMessage(runtime, db, serverKey, environmentId, index + 1)).toEqual({
          card: true
        })
      }
      expect(listPairedServerPrompts(db).map((row) => row.server_key)).toEqual(
        cases.map(([serverKey]) => serverKey)
      )
    })
  })

  it('runs once: turning a migrated computer off or unpairing it stays off across restarts', async () => {
    // Also covers a v54 database from a sharing build that already carried per-agent allowances.
    seedPreMigration(
      `
      INSERT INTO paired_server_allowances (server_key, bot_id, environment_id, always)
        VALUES ('S_allowed', 'a', 'env_allowed', 1);
    `,
      54
    )

    await open((db) => {
      expect(getPairedServerAccess(db, 'S_allowed')).toEqual({
        state: 'allowed',
        environmentId: 'env_allowed'
      })
      setPairedServerAccess(db, {
        serverKey: 'S_allowed',
        environmentId: 'env_allowed',
        state: 'dismissed'
      })
    })

    // Restart after turning it off: stays dismissed.
    await open((db) => {
      expect(getPairedServerAccess(db, 'S_allowed')).toEqual({
        state: 'dismissed',
        environmentId: 'env_allowed'
      })
      forgetServerRoute(db, 'env_allowed')
    })

    // Restart after unpairing: stays removed and never flips back on.
    await open((db) => {
      expect(getPairedServerAccess(db, 'S_allowed')).toBeNull()
      expect(listPairedServerAccess(db)).toEqual([])
    })
  })

  it('keeps old rows unchanged so an older build reading them afterward still works', async () => {
    const before = seedPreMigration(`
      INSERT INTO paired_server_allowances (server_key, bot_id, environment_id, always, created_at)
        VALUES ('S_allowed', 'a', 'env_allowed', 1, '2026-01-01 00:00:00'),
               ('S_removed', 'a', 'env_removed', 0, '2026-01-01 00:00:00');
      INSERT INTO paired_server_introductions (server_key, root_session, bot_id, environment_id)
        VALUES ('S_intro', 'orca_session_id:chat', 'a', 'env_intro');
    `)

    await open((db) => {
      expect(getPairedServerAccess(db, 'S_allowed')?.state).toBe('allowed')
      setPairedServerAccess(db, {
        serverKey: 'S_allowed',
        environmentId: 'env_allowed',
        state: 'dismissed'
      })
    })

    // An older build reads paired_server_allowances and paired_server_introductions directly.
    await open((db) => {
      expect(oldRows(db)).toEqual(before)
      expect(
        db.db
          .prepare(
            'SELECT 1 FROM paired_server_allowances WHERE server_key = ? AND bot_id = ? AND always = 1'
          )
          .get('S_allowed', 'a')
      ).toBeDefined()
      expect(
        db.db
          .prepare(
            'SELECT 1 FROM paired_server_allowances WHERE server_key = ? AND bot_id = ? AND always = 1'
          )
          .get('S_removed', 'a')
      ).toBeUndefined()
      expect(
        db.db
          .prepare(
            'SELECT 1 FROM paired_server_introductions WHERE server_key = ? AND root_session = ? AND bot_id = ?'
          )
          .get('S_intro', 'orca_session_id:chat', 'a')
      ).toBeDefined()
    })
  })
})
