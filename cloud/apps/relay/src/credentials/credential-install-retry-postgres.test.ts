import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RelayDatabase } from '../database/database.js'
import { openRelayDatabase } from '../database/open-relay-database.js'
import { hashCredential, INVITE_BUSY, RelayCredentialStore } from './credential-store.js'

const databaseUrl = process.env.ORCA_RELAY_TEST_POSTGRES_URL
const describePostgres = databaseUrl ? describe : describe.skip

const injected = 'relay_install_retry_test'
const userId = `install-retry-${randomUUID()}`

// A phone whose install is lost to a transient error has no credential to come back with.
describePostgres('credential install under transient PostgreSQL errors', () => {
  let database: RelayDatabase
  let store: RelayCredentialStore

  beforeAll(async () => {
    database = await openRelayDatabase({ databaseUrl, dataDir: '' })
    store = new RelayCredentialStore(database, () => 100)
  })

  afterEach(async () => {
    await database.query(`DROP TRIGGER IF EXISTS ${injected} ON relay_install_results`)
    await database.query(`DROP FUNCTION IF EXISTS ${injected}()`)
    await database.query(`DROP SEQUENCE IF EXISTS ${injected}_tries`)
  })

  afterAll(async () => {
    for (const table of [
      'relay_install_results',
      'relay_devices',
      'relay_connection_bases',
      'relay_invites',
      'relay_audit_events'
    ]) {
      await database.query(`DELETE FROM ${table} WHERE user_id = ?`, [userId])
    }
    await database.query('DELETE FROM relay_rate_windows WHERE scope_key = ?', [
      `account:${userId}`
    ])
    await database.close()
  })

  // The result row is the install's last write before its audit event, so a failure there must undo the rest.
  async function installFailing(code: string, times: number) {
    const identity = { userId, relayHostId: randomUUID().replaceAll('-', '').slice(0, 16) }
    const relayDeviceId = 'phone'
    const invite = await store.createInvite(identity, relayDeviceId)
    const reservation = await store.reserveCredential(identity.relayHostId, invite.inviteToken)
    if (!reservation || reservation === INVITE_BUSY) {
      throw new Error('invite did not reserve')
    }
    const basisConnId = `basis-${identity.relayHostId}`
    await store.recordConnectionBasis({
      ...reservation,
      basisConnId,
      owningControlGeneration: 1,
      deadline: reservation.leaseExpiresAt
    })
    await database.query(`CREATE SEQUENCE ${injected}_tries`)
    await database.query(`CREATE FUNCTION ${injected}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.user_id = '${userId}' AND nextval('${injected}_tries') <= ${times} THEN
          RAISE EXCEPTION 'injected' USING ERRCODE = '${code}';
        END IF;
        RETURN NEW;
      END $$`)
    await database.query(`CREATE TRIGGER ${injected} BEFORE INSERT ON relay_install_results
      FOR EACH ROW EXECUTE FUNCTION ${injected}()`)
    const outcome = await store
      .installCredential({
        ...identity,
        relayDeviceId,
        reqId: 'install-1',
        newResumeTokenHash: hashCredential('resume-1'),
        owningControlGeneration: 1,
        authorization: { mode: 'relay-basis', basisConnId }
      })
      .then(
        ({ currentVersion }) => `version ${currentVersion}`,
        (error: { code?: string }) => `error ${error.code}`
      )
    const [tries] = await database.query(`SELECT last_value FROM ${injected}_tries`)
    const rows = async (sql: string) =>
      await database.query(`${sql} WHERE user_id = ? AND relay_host_id = ?`, [
        userId,
        identity.relayHostId
      ])
    return {
      outcome,
      tries: Number(tries?.last_value),
      results: (await rows('SELECT req_id FROM relay_install_results')).length,
      devices: (await rows('SELECT current_version FROM relay_devices')).length,
      invite: (await rows('SELECT state FROM relay_invites'))[0]?.state
    }
  }

  // The transaction itself gives up after three tries; the store starts it again.
  it('installs once after a transaction gave up on deadlocks', async () => {
    expect(await installFailing('40P01', 3)).toEqual({
      outcome: 'version 1',
      tries: 4,
      results: 1,
      devices: 1,
      invite: 'consumed'
    })
  })

  it.each([
    ['40P01', 12],
    // The transaction never retries a unique violation, so only the store's four tries count.
    ['23505', 4]
  ])('gives up after %s failed %i times and leaves the invite usable', async (code, tries) => {
    expect(await installFailing(code, tries)).toEqual({
      outcome: `error ${code}`,
      tries,
      results: 0,
      devices: 0,
      invite: 'reserved'
    })
  })
})
