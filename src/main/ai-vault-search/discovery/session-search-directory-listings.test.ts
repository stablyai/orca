import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SessionSearchDirectoryListings } from './session-search-directory-listings'

it('matches listed spellings ignoring case', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-search-listing-'))
  try {
    await writeFile(join(directory, 'Session.jsonl'), '{}\n')
    const listings = new SessionSearchDirectoryListings()
    await listings.namesIn(directory)
    expect(listings.caseVariantsIn(directory, 'SESSION.JSONL')).toEqual(['Session.jsonl'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
