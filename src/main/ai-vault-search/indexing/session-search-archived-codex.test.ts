import { link, mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { jsonLines } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { discoverSessionSearchCandidates } from '../discovery/session-search-scan-roots'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

const ID = '019f0000-1111-7222-8333-444444444444'
const NAME = `rollout-2026-05-01T10-00-00-${ID}.jsonl`

async function writeRollout(path: string, question = 'archived question'): Promise<string> {
  const text = `${jsonLines([
    { type: 'session_meta', payload: { id: ID, cwd: '/repo/app' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: question }
    }
  ])}\n`
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, path.endsWith('.zst') ? zstdCompressSync(Buffer.from(text)) : text)
  return path
}

it.each([
  ['', '.zst'],
  ['.zst', '']
])(
  'searches an archived Codex chat until a live copy replaces it (live%s, archived%s)',
  async (liveSuffix, archivedSuffix) => {
    const harness = await openSessionSearchIndexerHarness('orca-search-archived-codex')
    try {
      const codexHome = join(harness.root, 'codex')
      const accountHome = join(harness.root, 'codex-accounts', 'a', 'home')
      const roots = {
        ...harness.roots,
        codexSessionsDir: join(codexHome, 'sessions'),
        defaultCodexHomeDir: codexHome,
        additionalCodexSessionsDirs: [join(accountHome, 'sessions')]
      }
      const searched = async () =>
        (await discoverSessionSearchCandidates(roots, { limitPerAgent: 10 })).candidates.map(
          (candidate) => candidate.file.path
        )

      const archived = await writeRollout(
        join(codexHome, 'archived_sessions', NAME + archivedSuffix)
      )
      await writeRollout(join(codexHome, 'archived_sessions', 'nested', NAME))
      await writeRollout(join(codexHome, 'archived_sessions', 'notes.jsonl'))
      expect(await searched()).toEqual([archived])
      expect((await scanAiVaultSessions(roots)).sessions).toEqual([])
      // A finished worker's thread is archived by Orca, not the user, so its history must stay listed.
      const listed = await scanAiVaultSessions({ ...roots, archivedCodexThreadIds: [ID] })
      expect(listed.sessions.map((session) => session.filePath)).toEqual([archived])

      const live = await writeRollout(
        join(accountHome, 'sessions', '2026', '05', '01', NAME + liveSuffix)
      )
      expect(await searched()).toEqual([live])
    } finally {
      await harness.cleanup()
    }
  }
)

it('keeps one row per chat when passes list an archived copy apart from its live one', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-search-archived-codex-passes')
  const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  try {
    const codexHome = join(harness.root, 'codex')
    const accountHome = join(harness.root, 'codex-accounts', 'a', 'home')
    const roots = {
      ...harness.roots,
      codexSessionsDir: join(codexHome, 'sessions'),
      defaultCodexHomeDir: codexHome,
      additionalCodexSessionsDirs: [join(accountHome, 'sessions')]
    }
    const rolloutName = (day: string) => NAME.replace('05-01', `05-${day}`)
    const archivedPath = (home: string, day: string) =>
      join(home, 'archived_sessions', rolloutName(day))
    const livePath = (day: string) =>
      join(accountHome, 'sessions', '2026', '05', day, rolloutName(day))
    const modifiedOn = (path: string, day: string) => {
      const at = new Date(`2026-05-${day}T10:00:00Z`)
      return utimes(path, at, at)
    }
    const live = await Promise.all(
      ['01', '02', '03', '04'].map((day) => writeRollout(livePath(day)))
    )
    await mkdir(join(codexHome, 'archived_sessions'), { recursive: true })
    await link(live[0], archivedPath(codexHome, '01'))
    // Archived here, then continued in the account home.
    await writeRollout(archivedPath(codexHome, '02'), 'older question')
    await Promise.all(live.map((path, index) => modifiedOn(path, `1${index}`)))
    await modifiedOn(archivedPath(codexHome, '02'), '05')

    let previousRootsWithFiles: ReadonlySet<string> | undefined
    let degradedRoots: string[] = []
    const rowsAfter = async (full: boolean) => {
      const result = await runSessionSearchPass({
        store,
        roots,
        full,
        recentPerAgent: 2,
        previousRootsWithFiles,
        listings: new SessionSearchDirectoryListings()
      })
      previousRootsWithFiles = result.rootsWithFiles
      degradedRoots = result.degradedRoots.map(({ root }) => root)
      return store
        .files()
        .map((row) => row.path)
        .sort()
    }
    for (const full of [true, false, true, false]) {
      expect(await rowsAfter(full)).toEqual(live)
    }

    await mkdir(join(accountHome, 'archived_sessions'))
    await rename(live[3], archivedPath(accountHome, '04'))
    const withArchived = [archivedPath(accountHome, '04'), ...live.slice(0, 3)]
    expect(await rowsAfter(false)).toEqual(withArchived)

    await rm(codexHome, { recursive: true })
    const unmountedHome = `${accountHome}-unmounted`
    await rename(accountHome, unmountedHome)
    for (const full of [true, false, true]) {
      expect(await rowsAfter(full)).toEqual(withArchived)
    }
    await mkdir(accountHome)
    for (const full of [true, false, true]) {
      expect(await rowsAfter(full)).toEqual(withArchived)
    }
    await rm(accountHome, { recursive: true })
    await rename(unmountedHome, accountHome)
    expect(await rowsAfter(true)).toEqual(withArchived)

    await rm(join(accountHome, 'archived_sessions'), { recursive: true })
    expect(await rowsAfter(true)).toEqual(withArchived)
    for (const full of [false, true]) {
      expect(await rowsAfter(full)).toEqual(live.slice(0, 3))
      expect(degradedRoots).toEqual([])
    }
  } finally {
    unregister()
    store.close()
    await harness.cleanup()
  }
})
