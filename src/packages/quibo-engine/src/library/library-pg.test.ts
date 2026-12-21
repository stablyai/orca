import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createPgLibraryStore, indexLibrary } from '.'

describe.skipIf(!process.env[TEST_DSN_ENV])('library index in Postgres', () => {
  let temp: TemporaryDatabase
  let root: string
  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    root = await mkdtemp(join(tmpdir(), 'library-pg-'))
    await mkdir(join(root, 'knowledge'))
    await writeFile(
      join(root, 'knowledge', 'pricing.md'),
      '# Pricing\n\nAnnual plans renew in March.\n'
    )
  })
  afterAll(async () => {
    await temp.drop()
    await rm(root, { recursive: true, force: true })
  })

  it('searches the cache and rebuilds it from git', async () => {
    const store = createPgLibraryStore(temp.db)
    await indexLibrary(store, [{ source: 'repo:web', root }])
    expect((await store.search({ text: 'renew' })).map((entry) => entry.title)).toEqual(['Pricing'])
    await store.clear()
    expect(await store.search({})).toEqual([])
    await indexLibrary(store, [{ source: 'repo:web', root }])
    expect(await store.search({ kind: 'knowledge' })).toHaveLength(1)
  })
})
