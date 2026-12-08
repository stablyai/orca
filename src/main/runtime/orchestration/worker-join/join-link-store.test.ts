import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { decodeWorkerJoinLink } from '../../../../shared/orchestration/worker-join/worker-join-link'
import { checkJoinLink, mintJoinLink, revokeJoinLink, consumeJoinLink } from './join-link-store'
import {
  countActiveMembers,
  forgetReplacedWorker,
  insertJoinedWorker,
  isInstallationRetired,
  resumeJoinedWorker,
  retireJoinedWorker
} from './joined-worker-store'
import { hashSecret } from './worker-join-secrets'

const ENDPOINT = { addresses: ['10.0.0.5'], port: 6768, publicKeyB64: `${'A'.repeat(43)}=` }
const NOW = Date.parse('2026-12-01T10:00:00Z')

let db: OrchestrationDb
afterEach(() => db.close())

function mint(kind: 'host' | 'pool', ttlSeconds?: number) {
  const made = mintJoinLink(
    db,
    { kind, ...(kind === 'pool' ? { pool: 'p1' } : {}), trust: 'none', ttlSeconds },
    ENDPOINT,
    NOW
  )
  return { ...made, secret: decodeWorkerJoinLink(made.link)!.secret }
}

describe('worker join links', () => {
  it('stores only the hash, admits a host link once, and refuses revoked and expired links', () => {
    db = new OrchestrationDb(':memory:')
    const host = mint('host')
    const rows = JSON.stringify(db.db.prepare('SELECT * FROM worker_join_links').all())
    expect(rows).not.toContain(host.secret)
    expect(rows).toContain(hashSecret(host.secret))

    expect(
      checkJoinLink(db, host.summary.id, 'wrong-secret-wrong-secret-wrong-secret', NOW)
    ).toEqual({ ok: false, code: 'join_link_invalid' })
    expect(checkJoinLink(db, host.summary.id, host.secret, NOW).ok).toBe(true)
    expect(consumeJoinLink(db, host.summary.id)).toBe(true)
    expect(consumeJoinLink(db, host.summary.id)).toBe(false)
    expect(checkJoinLink(db, host.summary.id, host.secret, NOW)).toEqual({
      ok: false,
      code: 'join_link_used'
    })

    const late = mint('host', 60)
    expect(checkJoinLink(db, late.summary.id, late.secret, NOW + 61_000)).toEqual({
      ok: false,
      code: 'join_link_expired'
    })

    const pool = mint('pool')
    expect(consumeJoinLink(db, pool.summary.id) && consumeJoinLink(db, pool.summary.id)).toBe(true)
    expect(revokeJoinLink(db, pool.summary.id, NOW)).toBe(true)
    expect(checkJoinLink(db, pool.summary.id, pool.secret, NOW)).toEqual({
      ok: false,
      code: 'join_link_revoked'
    })
  })

  it('counts seats by live members, retires installations for good, and resumes only with the credential', () => {
    db = new OrchestrationDb(':memory:')
    const worker = (environmentId: string, installationId: string) =>
      insertJoinedWorker(db, {
        environmentId,
        tunnelId: `t-${environmentId}`,
        name: environmentId,
        installationId,
        machineKey: 'f'.repeat(64),
        pool: 'p1',
        linkId: 'l1',
        credentialHash: hashSecret(`cred-${environmentId}`)
      })
    worker('e1', 'i1')
    worker('e2', 'i2')
    expect(countActiveMembers(db, 'p1')).toBe(2)
    expect(resumeJoinedWorker(db, 'e1', 'cred-e2')).toBeNull()
    expect(resumeJoinedWorker(db, 'e1', 'cred-e1')?.tunnelId).toBe('t-e1')

    expect(retireJoinedWorker(db, 'e1', NOW)).toBe(true)
    expect(countActiveMembers(db, 'p1')).toBe(1)
    expect(isInstallationRetired(db, 'i1')).toBe(true)
    expect(isInstallationRetired(db, 'i2')).toBe(false)
    expect(resumeJoinedWorker(db, 'e1', 'cred-e1')).toBeNull()

    // A rejoin replaces e2 without retiring its installation: only the owner's removal does that.
    expect(forgetReplacedWorker(db, 'e2')).toBe(true)
    expect(isInstallationRetired(db, 'i2')).toBe(false)
    expect(resumeJoinedWorker(db, 'e2', 'cred-e2')).toBeNull()
    expect(countActiveMembers(db, 'p1')).toBe(0)
  })
})
