import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readOpenCodeGoStoredCredential } from '../../../foreign-sqlite-readers/readers/opencode-go-credential'
import SyncDatabase from '../../../sqlite/sync-database'
import { resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

// The worker entry exists only in a build, so read the database in-process.
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readOpenCodeGoCredential: async (path: string) => readOpenCodeGoStoredCredential(path)
}))

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('reads an OpenCode auth.json saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-auth-'))
  await mkdir(join(dir, 'opencode'))
  await writeFile(
    join(dir, 'opencode', 'auth.json'),
    '\uFEFF{"opencode-go":{"type":"api","key":"saved-go-key"}}'
  )

  expect(
    await resolveOpenCodeGoApiKey({ backend: 'v1', environment: { XDG_DATA_HOME: dir } })
  ).toEqual({ status: 'found', key: 'saved-go-key', tier: 'opencode-auth-file' })
})

it('never runs a disabled OpenCode CLI but still finds its saved Go key', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-probe-'))
  const bin = join(dir, 'bin')
  await mkdir(bin)
  const win = process.platform === 'win32'
  for (const [agent, version] of [
    ['opencode', '1.3.13'],
    ['opencode2', '2.4.3']
  ]) {
    const script = win
      ? `@echo off\r\nif "%1"=="--version" echo called>"%PROBE_DIR%\\${agent}.ran"\r\necho ${version}\r\n`
      : `#!/bin/sh\n[ "$1" = --version ] && : > "$PROBE_DIR/${agent}.ran"\necho ${version}\n`
    await writeFile(join(bin, win ? `${agent}.cmd` : agent), script, { mode: 0o755 })
  }
  const environment = {
    PATH: bin,
    PATHEXT: '.CMD',
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    PROBE_DIR: dir,
    XDG_DATA_HOME: dir,
    OPENCODE_AUTH_CONTENT: '{"opencode-go":{"type":"api","key":"v1-key"}}',
    OPENCODE_API_KEY: 'env-key'
  }
  const disabled = new Set(['opencode', 'opencode2'])
  const input = { environment, isAgentEnabled: (agent: string) => !disabled.has(agent) }
  const ranCommands = async () => (await readdir(dir)).filter((name) => name.endsWith('.ran'))
  const authFile = join(dir, 'opencode', 'auth.json')
  await mkdir(join(dir, 'opencode'))
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'v1-key',
    tier: 'opencode-auth-content'
  })

  await writeFile(authFile, '{"opencode-go":{"type":"api","key":"saved-key"}}')
  const withoutInlineGoKey = {
    ...input,
    environment: { ...environment, OPENCODE_AUTH_CONTENT: '{}' }
  }
  expect(await resolveOpenCodeGoApiKey(withoutInlineGoKey)).toEqual({
    status: 'found',
    key: 'saved-key',
    tier: 'opencode-auth-file'
  })

  const databaseFile = join(dir, 'opencode', 'opencode.db')
  const db = new SyncDatabase(databaseFile)
  try {
    db.exec(`CREATE TABLE credential (
      id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL,
      connector_id text, method_id text, active integer,
      time_created integer NOT NULL, time_updated integer NOT NULL
    );
    INSERT INTO credential (id, integration_id, label, value, time_created, time_updated)
    VALUES ('cred', 'opencode-go', 'Go', '{"type":"key","key":"imported-key"}', 1, 1);`)
  } finally {
    db.close()
  }
  expect(await resolveOpenCodeGoApiKey(withoutInlineGoKey)).toEqual({
    status: 'found',
    key: 'imported-key',
    tier: 'opencode-credential-database',
    alternate: { key: 'saved-key', tier: 'opencode-auth-file' }
  })
  await rm(authFile)
  expect(await resolveOpenCodeGoApiKey(withoutInlineGoKey)).toEqual({
    status: 'found',
    key: 'imported-key',
    tier: 'opencode-credential-database',
    alternate: { key: 'env-key', tier: 'environment' }
  })
  expect(await ranCommands()).toEqual([])
  await rm(databaseFile)

  disabled.delete('opencode2')
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'env-key',
    tier: 'environment'
  })
  expect(await ranCommands()).toEqual(['opencode2.ran'])

  disabled.delete('opencode')
  disabled.add('opencode2')
  expect(await resolveOpenCodeGoApiKey(input)).toEqual({
    status: 'found',
    key: 'v1-key',
    tier: 'opencode-auth-content'
  })
})
