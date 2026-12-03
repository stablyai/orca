import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { openCodeStatelessAccountStore } from './opencode-stateless-text-account'

vi.mock('../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async () => {
  const { readOpenCodeStatelessAccount } =
    await import('../../foreign-sqlite-readers/readers/opencode-stateless-credentials')
  return { queryOpenCodeStatelessCredential: readOpenCodeStatelessAccount }
})

it('pins the active OpenCode credential across a switch without touching the source database', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-opencode-credential-selection-'))
  const path = join(root, 'opencode.db')
  try {
    const source = new SyncDatabase(path)
    try {
      source.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, active INTEGER,
          time_created INTEGER, time_updated INTEGER, value TEXT);
        INSERT INTO credential VALUES
          ('cred_work', 'openai', 1, 1, 1, '{"type":"key","key":"work"}'),
          ('cred_personal', 'openai', 0, 2, 2, '{"type":"key","key":"personal"}'),
          ('cred_other', 'anthropic', 1, 3, 3, '{"type":"oauth"}');
      `)
    } finally {
      source.close()
    }

    const env = { OPENAI_API_KEY: 'ambient', ANTHROPIC_API_KEY: 'ambient' }
    const current = async () => true
    const store = await openCodeStatelessAccountStore(path)
    const selected = await store.bind('openai/gpt-6.2-sol', env, current)
    expect(selected.binding.account).toEqual({ id: 'cred_work', key: 'work' })
    expect(selected.environment).toEqual({})
    await expect(store.bind('anthropic/claude-fable-5-2', env, current)).rejects.toThrow(
      'The active OpenCode credential is not a plain API key'
    )
    expect(await readdir(root)).toEqual(['opencode.db'])

    const login = new SyncDatabase(path)
    try {
      login.exec(
        `UPDATE credential SET active = id = 'cred_personal' WHERE integration_id = 'openai'`
      )
      await expect(selected.binding.checkCurrent()).rejects.toMatchObject({
        code: 'connection_changed'
      })
      const refreshed = await openCodeStatelessAccountStore(path)
      const bound = await refreshed.bind('openai/gpt-6.2-sol', env, current)
      expect(bound.binding.account).toEqual({ id: 'cred_personal', key: 'personal' })
    } finally {
      login.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
