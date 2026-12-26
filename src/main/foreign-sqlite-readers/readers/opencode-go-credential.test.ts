import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { readOpenCodeGoStoredCredential } from './opencode-go-credential'

// OpenCode 2.4's credential table, as it ships in opencode.db.
const CREDENTIAL_TABLE = `
  CREATE TABLE credential (
    id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL,
    connector_id text, method_id text, active integer,
    time_created integer NOT NULL, time_updated integer NOT NULL
  );
`
const FUTURE_MS = Date.UTC(3000, 0, 1)
const PAST_MS = Date.UTC(2000, 0, 1)

type Row = { integration: string; active: 0 | 1 | null; value: Record<string, unknown> }

function consoleLogin(overrides: Record<string, unknown> = {}, metadata = {}): Row['value'] {
  return {
    type: 'oauth',
    methodID: 'device',
    access: 'fixture-access-token',
    refresh: 'fixture-refresh-token',
    expires: FUTURE_MS,
    metadata: { server: 'https://opencode.ai/console', orgID: 'org_fixture', ...metadata },
    ...overrides
  }
}

let root: string
let dbPath: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-go-credential-')))
  dbPath = join(root, 'opencode.db')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeCredentials(rows: Row[]): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(CREDENTIAL_TABLE)
    rows.forEach((row, index) => {
      db.prepare(
        `INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated)
         VALUES (?, ?, 'Personal', ?, ?, ?, ?)`
      ).run(`cred_${index}`, row.integration, JSON.stringify(row.value), row.active, index, index)
    })
  } finally {
    db.close()
  }
}

describe('readOpenCodeGoStoredCredential', () => {
  it('reads the active OpenCode Console sign-in with its org, ahead of a newer inactive one', () => {
    writeCredentials([
      { integration: 'opencode', active: 1, value: consoleLogin() },
      { integration: 'opencode', active: 0, value: consoleLogin({ access: 'switched-away' }) }
    ])
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({
      status: 'found',
      integration: 'opencode',
      key: 'fixture-access-token',
      orgId: 'org_fixture'
    })
  })

  it('prefers a /connect Go key over the Console sign-in', () => {
    writeCredentials([
      { integration: 'opencode', active: 1, value: consoleLogin() },
      { integration: 'opencode-go', active: null, value: { type: 'key', key: 'fixture-go-key' } }
    ])
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({
      status: 'found',
      integration: 'opencode-go',
      key: 'fixture-go-key'
    })
  })

  it('treats an OpenCode 2.6.x key-only row under opencode as the Go key', () => {
    writeCredentials([
      { integration: 'opencode', active: 1, value: { type: 'key', key: 'fixture-26-go-key' } }
    ])
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({
      status: 'found',
      integration: 'opencode-go',
      key: 'fixture-26-go-key'
    })
  })

  it('reports missing for a 2.6.x key minted by another console server', () => {
    writeCredentials([
      {
        integration: 'opencode',
        active: 1,
        value: {
          type: 'key',
          key: 'fixture-foreign-key',
          metadata: { server: 'https://console.example.com' }
        }
      }
    ])
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({ status: 'missing' })
  })

  it('ignores a 2.6.x key from another console server and still reads an explicit Go key', () => {
    writeCredentials([
      { integration: 'opencode-go', active: null, value: { type: 'key', key: 'fixture-go-key' } },
      {
        integration: 'opencode',
        active: 1,
        value: {
          type: 'key',
          key: 'fixture-foreign-key',
          metadata: { server: 'console.opencode.ai:8443' }
        }
      }
    ])
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({
      status: 'found',
      integration: 'opencode-go',
      key: 'fixture-go-key'
    })
  })

  it.each<[string, Row[]]>([
    [
      'a sign-in without an org (likely a Zen key)',
      [{ integration: 'opencode', active: 1, value: consoleLogin({}, { orgID: undefined }) }]
    ],
    [
      'a sign-in from another console server',
      [
        {
          integration: 'opencode',
          active: 1,
          value: consoleLogin({}, { server: 'https://console.example.com' })
        }
      ]
    ],
    [
      'an external sign-in',
      [{ integration: 'opencode', active: 1, value: { type: 'external', methodID: 'cli' } }]
    ],
    [
      'credentials for other integrations',
      [{ integration: 'anthropic', active: 1, value: { type: 'key', key: 'fixture-other-key' } }]
    ],
    [
      'an expired sign-in Orca must not refresh',
      [{ integration: 'opencode', active: 1, value: consoleLogin({ expires: PAST_MS }) }]
    ]
  ])('reports missing for %s', (_case, rows) => {
    writeCredentials(rows)
    expect(readOpenCodeGoStoredCredential(dbPath)).toEqual({ status: 'missing' })
  })
})
