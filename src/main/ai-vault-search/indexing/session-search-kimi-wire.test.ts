import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { writeJsonlFile } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession
} from '../storage/session-search-index-test-fixture'
import { SessionSearchStore } from '../storage/session-search-store'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { runSessionSearchPass } from './session-search-pass'

test('Kimi wire changes refresh search without losing indexed turns during a read failure', async () => {
  const harness = await openSessionSearchIndexerHarness('ss-kimi-wire')
  const store = new SessionSearchWorkerStore(harness.databasePath, (error) => {
    throw error
  })
  const detach = registerSessionSearchIndexConsumer(store)
  const root = join(harness.root, 'sessions')
  const roots = { ...harness.roots, kimiSessionsDir: root }
  const session = join(root, 'wd_fixture', 'session_example')
  const wire = join(session, 'agents', 'primary', 'wire.jsonl')
  const writeTurn = (content: string) =>
    writeJsonlFile(wire, [
      {
        type: 'context.append_message',
        message: { role: 'user', origin: { kind: 'user' }, content }
      }
    ])
  const pass = () =>
    runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 100,
      listings: new SessionSearchDirectoryListings()
    })
  const hits = (query: string) =>
    harness.write(
      (db) =>
        new SessionSearchEngine(db).search({ query, scope: 'conversation', titles: false }).hits
          .length
    )
  try {
    await writeTurn('initialprompt')
    await writeFile(
      join(session, 'state.json'),
      JSON.stringify({ version: 2, agents: { primary: { type: 'main' } } })
    )
    await pass()
    expect(hits('initialprompt')).toBe(1)

    // A directory in place of the wire refuses reads even under a privileged test account.
    await rm(wire)
    await pass()
    expect(hits('initialprompt')).toBe(1)
    await mkdir(wire)
    for (let i = 0; i < 4; i++) {
      await pass()
    }
    expect(hits('initialprompt')).toBe(1)
    expect(store.stateCounts().failed).toBe(1)
    expect((await scanAiVaultSessions(roots)).sessions[0]?.messageCount).toBe(1)

    await rm(wire, { recursive: true })
    await writeTurn('restoredprompt')
    await pass()
    expect(hits('restoredprompt')).toBe(1)
    expect(hits('initialprompt')).toBe(0)
    expect(store.stateCounts().failed).toBe(0)
  } finally {
    detach()
    store.close()
    await store.retired()
    await harness.cleanup()
  }
})

test('closing a Kimi refresh between commits keeps previously indexed turns searchable', async () => {
  const index = await openSessionSearchIndexFile('ss-kimi-refresh')
  const pending: Promise<boolean>[] = []
  const store = new SessionSearchStore(index.path, undefined, undefined, {
    commitChars: 8,
    scheduleDeferredCommit: (_candidate, run) => pending.push(run())
  })
  const refresh = (revision: number, messages: string[]) => {
    const candidate = syntheticCandidate({ contentRevision: revision })
    const write = store.beginWrite({ ...candidate, agent: 'kimi' }, 'replace', 0)!
    for (const text of messages) {
      write.add({ role: 'user', text, timestamp: null })
    }
    const session = syntheticSession({ agent: 'kimi', messageCount: messages.length })
    write.commit({ session, byteOffset: 4096, incomplete: false })
    write.discard()
    return pending.shift()
  }

  try {
    await refresh(1, ['firstprompt', 'prioranswer'])
    const inFlight = refresh(2, ['firstprompt', 'prioranswer', 'newprompt'])
    store.close()
    await inFlight
    const search = new SessionSearchEngine(index.db)
    expect(
      search.search({ query: 'prioranswer', scope: 'conversation', titles: false }).hits
    ).toHaveLength(1)
  } finally {
    store.close()
    await index.close()
  }
})
