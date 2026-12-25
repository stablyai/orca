import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  parseAntigravitySessionFile,
  readAntigravityOpeningPrompt
} from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-parser'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

async function writeChunkedTranscript(
  brainDir: string,
  sessionId: string,
  kind: 'transcript' | 'transcript_full',
  chunks: readonly (readonly Record<string, unknown>[])[]
): Promise<string[]> {
  const dir = join(brainDir, sessionId, '.system_generated', 'logs', 'chunks', kind)
  await mkdir(dir, { recursive: true })
  const paths: string[] = []
  for (const [index, records] of chunks.entries()) {
    const filePath = join(dir, `${String(index).padStart(8, '0')}.jsonl`)
    await writeFile(filePath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
    paths.push(filePath)
  }
  return paths
}

it.skipIf(process.platform === 'win32')(
  'rejects symlinked chunk series dirs and symlinked chunk files while allowing a symlinked .gemini root',
  async () => {
    const harness = await openSessionSearchIndexerHarness('orca-antigravity-chunk-symlinks')
    const outsideDir = join(harness.root, 'outside-secret')
    const home = join(harness.root, 'provider-home')
    const cli = join(home, '.gemini', 'antigravity-cli', 'brain')
    const hub = join(home, '.gemini', 'antigravity', 'brain')
    const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
    const unregister = registerSessionSearchIndexConsumer(store)
    try {
      await mkdir(outsideDir, { recursive: true })
      const outsideChunk = join(outsideDir, '00000000.jsonl')
      await writeFile(
        outsideChunk,
        `${JSON.stringify({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T10:00:00.000Z',
          content: '<USER_REQUEST>outsidesymlinksecret</USER_REQUEST>'
        })}\n`
      )

      // 1. Symlinked chunks/transcript series directory escaping brain root.
      const escapedSeriesChunks = join(hub, 'escaped-series', '.system_generated', 'logs', 'chunks')
      await mkdir(escapedSeriesChunks, { recursive: true })
      await symlink(outsideDir, join(escapedSeriesChunks, 'transcript'))

      // 2. Symlinked chunks directory escaping brain root.
      const escapedChunksLogs = join(hub, 'escaped-chunks', '.system_generated', 'logs')
      await mkdir(escapedChunksLogs, { recursive: true })
      const outsideChunksTree = join(harness.root, 'outside-chunks-tree')
      await mkdir(join(outsideChunksTree, 'transcript'), { recursive: true })
      await writeFile(
        join(outsideChunksTree, 'transcript', '00000000.jsonl'),
        `${JSON.stringify({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T10:00:00.000Z',
          content: '<USER_REQUEST>outsidechunksdirsecret</USER_REQUEST>'
        })}\n`
      )
      await symlink(outsideChunksTree, join(escapedChunksLogs, 'chunks'))

      // 3. Symlinked anchor chunk file inside a real series directory.
      const symLeafSeries = join(
        hub,
        'escaped-leaf',
        '.system_generated',
        'logs',
        'chunks',
        'transcript'
      )
      await mkdir(symLeafSeries, { recursive: true })
      const symLeafPath = join(symLeafSeries, '00000000.jsonl')
      await symlink(outsideChunk, symLeafPath)

      const roots = { ...harness.roots, antigravityAppHome: home, antigravityBrainDir: cli }
      const listed = await scanAiVaultSessions({ ...roots, includeAntigravityIdeSessions: true })
      expect(listed.sessions).toEqual([])

      await runSessionSearchPass({
        store,
        roots,
        full: true,
        recentPerAgent: 10,
        listings: new SessionSearchDirectoryListings()
      })
      const search = new SessionSearchEngine(store.connection)
      expect(search.search({ query: 'outsidesymlinksecret' }).hits).toEqual([])
      expect(search.search({ query: 'outsidechunksdirsecret' }).hits).toEqual([])

      const fixedTimeMs = Date.parse('2026-05-01T10:00:00.000Z')
      const fixedTimeIso = '2026-05-01T10:00:00.000Z'
      // Direct parser and opening-prompt entry points must also reject all three symlink shapes.
      for (const path of [
        join(escapedSeriesChunks, 'transcript', '00000000.jsonl'),
        join(escapedChunksLogs, 'chunks', 'transcript', '00000000.jsonl'),
        symLeafPath
      ]) {
        expect(
          await parseAntigravitySessionFile({
            path,
            mtimeMs: fixedTimeMs,
            modifiedAt: fixedTimeIso
          })
        ).toBeNull()
        expect(await readAntigravityOpeningPrompt(path)).toBeUndefined()
      }

      // 4. Legitimate symlinked ~/.gemini root still discovers and indexes real chunk series.
      const realGemini = join(harness.root, 'real-gemini')
      const linkedHome = join(harness.root, 'linked-home')
      await mkdir(linkedHome, { recursive: true })
      await writeChunkedTranscript(
        join(realGemini, 'antigravity', 'brain'),
        'legit-linked',
        'transcript',
        [
          [
            {
              source: 'USER_EXPLICIT',
              type: 'USER_INPUT',
              created_at: '2026-05-01T12:00:00.000Z',
              content: '<USER_REQUEST>legitlinkedrootneedle</USER_REQUEST>'
            }
          ]
        ]
      )
      await symlink(realGemini, join(linkedHome, '.gemini'))
      const linkedScan = await scanAiVaultSessions({
        ...harness.roots,
        antigravityAppHome: linkedHome,
        antigravityBrainDir: join(linkedHome, '.gemini', 'antigravity-cli', 'brain'),
        includeAntigravityIdeSessions: true
      })
      expect(linkedScan.sessions.map((s) => s.sessionId)).toEqual(['legit-linked'])
    } finally {
      unregister()
      store.close()
      await harness.cleanup()
    }
  }
)
