import { mkdirSync, writeFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { removeTempRoots, setup } from './claude-rotation-swap.test-fixtures'

afterEach(removeTempRoots)

it('reads a journal without both account fields as unreadable', async () => {
  const { folders, files } = setup(['a', 'b'])
  const journal = {
    at: 1,
    a: 'a',
    b: 'b',
    aFolder: folders.get('a'),
    bFolder: folders.get('b'),
    step: 'a_written',
    reason: 'test',
    kind: 'over',
    fromAccount: 'aaaaaaaa',
    toAccount: null,
    aOldRefresh: 'hash-a',
    bOldRefresh: 'hash-b'
  }
  mkdirSync(files.dir, { recursive: true })
  writeFileSync(files.journalPath, JSON.stringify(journal))
  expect(await files.loadJournal()).toEqual(journal)

  const withoutTo: Record<string, unknown> = { ...journal }
  delete withoutTo.toAccount
  writeFileSync(files.journalPath, JSON.stringify(withoutTo))
  expect(await files.loadJournal()).toBeNull()
  // Its backups may still hold a login, so it keeps blocking new swaps.
  expect(await files.journalExists()).toBe(true)
})
