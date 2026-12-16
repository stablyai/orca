import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  retireDeletedSessionSearchSources,
  type SessionSearchRetirement
} from './session-search-deleted-sources'
import type { SessionSearchDirectoryReader } from './session-search-directory-listings'

const root = join(tmpdir(), 'orca-search-case-fake')
const indexed = join(root, 'session.jsonl')

/** One listed directory holding `names`; exact-spelling lookups go to `entryExists`. */
function caseRenamedRoot(
  names: readonly string[],
  entryExists: SessionSearchDirectoryReader['entryExists']
): SessionSearchDirectoryReader {
  return {
    namesIn: async (directory) =>
      directory === root
        ? { listed: true, names: new Set(names) }
        : { listed: false, missing: true, message: `${directory} is missing` },
    caseVariantsIn: (directory, name) =>
      directory === root
        ? names.filter((candidate) => candidate.toLowerCase() === name.toLowerCase())
        : [],
    entryExists
  }
}

async function retire(
  paths: readonly string[],
  listings: SessionSearchDirectoryReader
): Promise<SessionSearchRetirement> {
  return retireDeletedSessionSearchSources({
    store: { removeFile: () => {} },
    paths,
    roots: [root],
    discovered: new Set(),
    listings
  })
}

it('keeps a case-renamed transcript whose indexed spelling still opens', async () => {
  const openable = new Set([indexed, join(root, 'Session.jsonl')])
  const listings = caseRenamedRoot(['Session.jsonl'], async (path) => ({
    found: openable.has(path)
  }))
  const result = await retire([indexed, join(root, 'deleted.jsonl')], listings)
  expect(result.retired).toEqual([join(root, 'deleted.jsonl')])
  expect(result.unverifiable).toEqual([])
})

it('keeps a row and degrades its root when the spelling lookup fails', async () => {
  const listings = caseRenamedRoot(['Session.jsonl'], async () => ({
    found: null,
    message: 'EACCES'
  }))
  const result = await retire([indexed], listings)
  expect(result.retired).toEqual([])
  expect(result.unverifiable).toEqual([indexed])
  expect(result.degradedRoots).toEqual([{ root, reason: 'EACCES' }])
})
