import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import {
  antigravityConversationDirFromTranscriptPath,
  antigravityConversationIdFromTranscriptPath,
  antigravitySiblingTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityFullTranscriptPath
} from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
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

it('discovers, lists, searches, and updates chunk-only Antigravity transcripts without duplicating monolithic ones', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-antigravity-chunks')
  const home = join(harness.root, 'provider-home')
  const cli = join(home, '.gemini', 'antigravity-cli', 'brain')
  const hub = join(home, '.gemini', 'antigravity', 'brain')
  const ide = join(home, '.gemini', 'antigravity-ide', 'brain')
  const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  try {
    // Monolithic CLI conversation that also has chunks must not duplicate into two sessions.
    const cliPath = await writeAntigravityTranscript(cli, 'cli-both', [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-05-01T09:00:00.000Z',
        content: '<USER_REQUEST>monolithiccliopening</USER_REQUEST>'
      }
    ])
    await writeChunkedTranscript(cli, 'cli-both', 'transcript', [
      [
        {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T09:00:00.000Z',
          content: '<USER_REQUEST>monolithiccliopening</USER_REQUEST>'
        }
      ]
    ])
    // Hub conversation stored only in multi-chunk transcript_full + transcript dirs.
    const hubChunks = await writeChunkedTranscript(hub, 'hub-chunked', 'transcript_full', [
      [
        {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T10:00:00.000Z',
          content: '<USER_REQUEST>chunkzeroopening</USER_REQUEST>'
        }
      ],
      [
        {
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-05-01T10:01:00.000Z',
          content: 'chunkoneanswerneedle'
        }
      ]
    ])
    await writeChunkedTranscript(hub, 'hub-chunked', 'transcript', [
      [
        {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T10:00:00.000Z',
          content: '<USER_REQUEST>chunkzeroopening</USER_REQUEST>'
        }
      ]
    ])
    await writeFile(join(hub, 'hub-chunked', 'plan.md'), '# Plan\n')
    // IDE conversation stored only under chunks/transcript.
    const ideChunks = await writeChunkedTranscript(ide, 'ide-chunked', 'transcript', [
      [
        {
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-05-01T11:00:00.000Z',
          content: '<USER_REQUEST>idechunkonlyneedle</USER_REQUEST>'
        }
      ]
    ])

    const roots = { ...harness.roots, antigravityAppHome: home, antigravityBrainDir: cli }
    const listed = await scanAiVaultSessions({ ...roots, includeAntigravityIdeSessions: true })
    const byId = new Map(listed.sessions.map((session) => [session.sessionId, session]))
    expect(listed.sessions.map((session) => session.sessionId).sort()).toEqual([
      'cli-both',
      'hub-chunked',
      'ide-chunked'
    ])
    expect(byId.get('cli-both')).toMatchObject({ filePath: cliPath, messageCount: 1 })
    expect(byId.get('hub-chunked')).toMatchObject({
      filePath: hubChunks[0],
      title: 'chunkzeroopening',
      messageCount: 2,
      antigravityArtifactPath: join(hub, 'hub-chunked', 'plan.md')
    })
    expect(byId.get('ide-chunked')).toMatchObject({
      filePath: ideChunks[0],
      title: 'idechunkonlyneedle',
      messageCount: 1
    })

    await runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 10,
      listings: new SessionSearchDirectoryListings()
    })
    const search = new SessionSearchEngine(store.connection)
    const hits = (query: string) =>
      search.search({ query, filters: { agents: ['antigravity'] } }).hits
    expect(hits('monolithiccliopening')).toMatchObject([
      { sessionId: 'cli-both', filePath: cliPath }
    ])
    expect(hits('chunkzeroopening')).toMatchObject([
      { sessionId: 'hub-chunked', filePath: hubChunks[0] }
    ])
    expect(hits('chunkoneanswerneedle')).toMatchObject([
      { sessionId: 'hub-chunked', filePath: hubChunks[0] }
    ])
    expect(hits('idechunkonlyneedle')).toMatchObject([
      { sessionId: 'ide-chunked', filePath: ideChunks[0] }
    ])

    // Appending a new chunk file re-indexes the conversation with the new chunk's messages.
    const chunk2Path = join(
      hub,
      'hub-chunked',
      '.system_generated',
      'logs',
      'chunks',
      'transcript_full',
      '00000002.jsonl'
    )
    await writeFile(
      chunk2Path,
      `${JSON.stringify({
        source: 'USER',
        type: 'REQUEST',
        created_at: '2026-05-01T10:02:00.000Z',
        content: '<USER_REQUEST>chunktwoappendedneedle</USER_REQUEST>'
      })}\n`
    )
    await runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 10,
      listings: new SessionSearchDirectoryListings()
    })
    expect(hits('chunktwoappendedneedle')).toMatchObject([
      { sessionId: 'hub-chunked', filePath: hubChunks[0] }
    ])
  } finally {
    unregister()
    store.close()
    await harness.cleanup()
  }
})

it('parses Windows and WSL chunked Antigravity transcript paths', () => {
  const winPath =
    'C:\\Users\\alice\\.gemini\\antigravity\\brain\\conv-win\\.system_generated\\logs\\chunks\\transcript_full\\00000000.jsonl'
  expect(antigravityConversationIdFromTranscriptPath(winPath)).toBe('conv-win')
  expect(antigravityConversationDirFromTranscriptPath(winPath)).toBe(
    'C:\\Users\\alice\\.gemini\\antigravity\\brain\\conv-win'
  )
  expect(isAntigravityFullTranscriptPath(winPath)).toBe(true)
  expect(antigravitySiblingTranscriptPath(winPath)).toBe(
    'C:\\Users\\alice\\.gemini\\antigravity\\brain\\conv-win\\.system_generated\\logs\\chunks\\transcript\\00000000.jsonl'
  )

  const wslPath =
    '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.gemini\\antigravity-ide\\brain\\conv-wsl\\.system_generated\\logs\\chunks\\transcript\\00000000.jsonl'
  expect(antigravityConversationIdFromTranscriptPath(wslPath)).toBe('conv-wsl')
  expect(antigravityConversationDirFromTranscriptPath(wslPath)).toBe(
    '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.gemini\\antigravity-ide\\brain\\conv-wsl'
  )
  expect(isAntigravityFullTranscriptPath(wslPath)).toBe(false)
})

it('orders Antigravity chunk files numerically, with or without zero padding', () => {
  const sorted = (names: string[]) => names.sort(compareAntigravityChunkFileNames)
  expect(sorted(['chunk_10.jsonl', 'chunk_2.jsonl', 'chunk_1.jsonl'])).toEqual([
    'chunk_1.jsonl',
    'chunk_2.jsonl',
    'chunk_10.jsonl'
  ])
  expect(sorted(['10.jsonl', '00000002.jsonl', '1.jsonl'])).toEqual([
    '1.jsonl',
    '00000002.jsonl',
    '10.jsonl'
  ])
})
