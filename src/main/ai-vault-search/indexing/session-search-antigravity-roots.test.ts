import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

it('searches Antigravity Hub and IDE transcripts alongside CLI transcripts', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-antigravity-search')
  const home = join(harness.root, 'provider-home')
  const cli = join(home, '.gemini', 'antigravity-cli', 'brain')
  const hub = join(home, '.gemini', 'antigravity', 'brain')
  const ide = join(home, '.gemini', 'antigravity-ide', 'brain')
  const managed = join(harness.root, 'managed', 'brain')
  const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  try {
    const fixtures = [
      ['cli', cli, 'clisearchneedle'],
      ['hub', hub, 'hubsearchneedle'],
      ['ide', ide, 'idesearchneedle'],
      ['managed', managed, 'managedsearchneedle']
    ] as const
    const paths = await Promise.all(
      fixtures.map(([id, dir, needle]) =>
        writeAntigravityTranscript(dir, id, [
          {
            source: 'USER_EXPLICIT',
            type: 'USER_INPUT',
            created_at: '2026-05-01T10:02:30.000Z',
            content: `<USER_REQUEST>${needle}</USER_REQUEST>`
          }
        ])
      )
    )
    const scan = await runSessionSearchPass({
      store,
      roots: {
        ...harness.roots,
        antigravityAppHome: home,
        antigravityBrainDir: cli,
        antigravityChatBrainDir: managed
      },
      full: true,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings()
    })
    const search = new SessionSearchEngine(store.connection)
    const hits = (query: string) =>
      search.search({ query, filters: { agents: ['antigravity'] } }).hits
    expect(hits('clisearchneedle')).toMatchObject([{ sessionId: 'cli', filePath: paths[0] }])
    expect(hits('hubsearchneedle')).toMatchObject([{ sessionId: 'hub', filePath: paths[1] }])
    expect(hits('idesearchneedle')).toMatchObject([{ sessionId: 'ide', filePath: paths[2] }])
    expect(hits('managedsearchneedle')).toEqual([])
    expect([...scan.rootsWithFiles].sort()).toEqual([cli, hub, ide].sort())
  } finally {
    unregister()
    store.close()
    await harness.cleanup()
  }
})
