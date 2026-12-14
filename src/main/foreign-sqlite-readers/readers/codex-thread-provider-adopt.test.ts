import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { adoptCodexThreadForHome } from './codex-thread-provider-adopt'

let home = ''

afterEach(() => rmSync(home, { recursive: true, force: true }))

function providers(): unknown[] {
  const db = new SyncDatabase(join(home, 'state_5.sqlite'), { readonly: true })
  try {
    return db.prepare('SELECT id, model_provider FROM threads ORDER BY id').all()
  } finally {
    db.close()
  }
}

it("sets only the moved thread's provider to the one this home's config names", () => {
  home = mkdtempSync(join(tmpdir(), 'orca-codex-home-'))
  const db = new SyncDatabase(join(home, 'state_5.sqlite'))
  db.exec(
    `CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT NOT NULL);
     INSERT INTO threads VALUES ('t-moved', 'orca-credential-gateway'), ('t-other', 'orca-credential-gateway')`
  )
  db.close()

  expect(adoptCodexThreadForHome(home, 't-moved', null)).toBe(true)
  expect(providers()).toEqual([
    { id: 't-moved', model_provider: 'openai' },
    { id: 't-other', model_provider: 'orca-credential-gateway' }
  ])

  writeFileSync(
    join(home, 'config.toml'),
    'model_provider = "ci-pool"\n[model_providers.ci-pool]\n'
  )
  expect(adoptCodexThreadForHome(home, 't-moved', null)).toBe(true)
  expect(providers()[0]).toEqual({ id: 't-moved', model_provider: 'ci-pool' })
})
