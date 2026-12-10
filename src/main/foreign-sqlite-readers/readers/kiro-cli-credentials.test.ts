import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { readKiroCliCredentials } from './kiro-cli-credentials'

const PROFILE = JSON.stringify({
  arn: 'arn:aws:codewhisperer:us-east-1:111122223333:profile/FAKEPROFILE'
})

function writeKiroDb(
  dbPath: string,
  rows: { auth?: Record<string, string | Uint8Array>; profile?: string | Uint8Array }
): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec('CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)')
    db.exec('CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT)')
    for (const [key, value] of Object.entries(rows.auth ?? {})) {
      db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)').run(key, value)
    }
    if (rows.profile !== undefined) {
      db.prepare('INSERT INTO state (key, value) VALUES (?, ?)').run(
        'api.codewhisperer.profile',
        rows.profile
      )
    }
  } finally {
    db.close()
  }
}

describe('readKiroCliCredentials', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-kiro-creds-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns missing when the database does not exist or has no token rows', () => {
    expect(readKiroCliCredentials(join(dir, 'absent.sqlite3'))).toEqual({ status: 'missing' })

    const dbPath = join(dir, 'data.sqlite3')
    writeKiroDb(dbPath, { profile: PROFILE })
    expect(readKiroCliCredentials(dbPath)).toEqual({ status: 'missing' })
  })

  it('reads OIDC token + profile ARN and strips refresh_token inside the worker', () => {
    const dbPath = join(dir, 'data.sqlite3')
    writeKiroDb(dbPath, {
      auth: {
        'kirocli:odic:token': JSON.stringify({
          access_token: 'fake-access-token',
          refresh_token: 'secret-refresh-token',
          expires_at: '2030-01-01T00:00:00.000Z',
          region: 'us-east-1'
        })
      },
      profile: PROFILE
    })

    const result = readKiroCliCredentials(dbPath)
    expect(result).toEqual({
      status: 'ok',
      credentials: {
        accessToken: 'fake-access-token',
        expiresAt: '2030-01-01T00:00:00.000Z',
        profileArn: 'arn:aws:codewhisperer:us-east-1:111122223333:profile/FAKEPROFILE',
        region: 'us-east-1',
        authKind: 'odic'
      }
    })
    expect(JSON.stringify(result)).not.toContain('secret-refresh-token')
  })

  it('supports social and external-idp tokens stored as bytes and prefers the freshest expiry', () => {
    const dbPath = join(dir, 'data.sqlite3')
    writeKiroDb(dbPath, {
      auth: {
        'kirocli:odic:token': JSON.stringify({
          access_token: 'expired-odic',
          expires_at: '2020-01-01T00:00:00.000Z'
        }),
        'kirocli:social:token': new TextEncoder().encode(
          JSON.stringify({
            access_token: 'fresh-social',
            refresh_token: 'social-refresh',
            expires_at: '2031-06-01T00:00:00.000Z'
          })
        )
      }
    })

    const result = readKiroCliCredentials(dbPath)
    expect(result).toEqual({
      status: 'ok',
      credentials: {
        accessToken: 'fresh-social',
        expiresAt: '2031-06-01T00:00:00.000Z',
        profileArn: null,
        region: null,
        authKind: 'social'
      }
    })
    expect(JSON.stringify(result)).not.toContain('social-refresh')
  })

  it('reports corrupt databases and token rows missing access_token as errors', () => {
    const missingAccessPath = join(dir, 'no-access.sqlite3')
    writeKiroDb(missingAccessPath, {
      auth: { 'kirocli:external-idp:token': JSON.stringify({ refresh_token: 'only-refresh' }) }
    })
    expect(readKiroCliCredentials(missingAccessPath)).toEqual({
      status: 'error',
      error: 'Unable to read the Kiro CLI login'
    })

    const corruptPath = join(dir, 'corrupt.sqlite3')
    writeFileSync(corruptPath, 'not a sqlite db'.repeat(64))
    expect(readKiroCliCredentials(corruptPath)).toEqual({
      status: 'error',
      error: 'Unable to read the Kiro CLI login'
    })
  })

  it('skips malformed JSON in one token row when another valid token row exists', () => {
    const dbPath = join(dir, 'partial-corrupt.sqlite3')
    writeKiroDb(dbPath, {
      auth: {
        'kirocli:odic:token': '{invalid-json',
        'kirocli:social:token': JSON.stringify({
          access_token: 'valid-social-token',
          expires_at: '2031-01-01T00:00:00.000Z'
        })
      }
    })
    expect(readKiroCliCredentials(dbPath)).toEqual({
      status: 'ok',
      credentials: {
        accessToken: 'valid-social-token',
        expiresAt: '2031-01-01T00:00:00.000Z',
        profileArn: null,
        region: null,
        authKind: 'social'
      }
    })
  })
})
