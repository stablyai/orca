import { expect, it } from 'vitest'
import type { TranscriptMessageRole } from '../../ai-vault/transcripts/session-transcript-consumers'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession
} from '../storage/session-search-index-test-fixture'
import { SessionSearchStore } from '../storage/session-search-store'
import { SessionSearchEngine } from './session-search-engine'

type Message = [role: TranscriptMessageRole, text: string]

/** Session ids count from 1 in the given order, each one day newer than the one before. */
async function openIndexOf(sessions: readonly Message[][], titles: readonly string[] = []) {
  const index = await openSessionSearchIndexFile('ss-inner-words')
  const store = new SessionSearchStore(index.path, (error) => {
    throw error
  })
  const engine = new SessionSearchEngine(index.db)
  sessions.forEach((messages, at) => {
    const sessionId = String(at + 1)
    const timestamp = `2026-09-0${sessionId}T00:00:00.000Z`
    const path = `/synthetic/${sessionId}.jsonl`
    const write = store.beginWrite(syntheticCandidate({ path }), 'replace', 0)
    for (const [role, text] of messages) {
      write?.add({ role, text, timestamp })
    }
    const session = syntheticSession({
      sessionId,
      filePath: path,
      updatedAt: timestamp,
      ...(titles[at] !== undefined && { title: titles[at] })
    })
    expect(write?.commit({ session, byteOffset: 50, incomplete: false })).toBe(true)
  })
  return {
    engine,
    close: async () => {
      store.close()
      await index.close()
    }
  }
}

it('finds title words after sound marks and preserves Unicode case matches across them', async () => {
  const titles = ['apiーk', 'apiーK', 'apiｰK', 'サーバーAPI', 'ｻｰﾊﾞｰAPI']
  const index = await openIndexOf(
    titles.map(() => [['user', 'hello']]),
    titles
  )
  try {
    const matches = (query: string) =>
      index.engine
        .search({ query })
        .hits.map((hit) => hit.title)
        .sort()

    expect(matches('apiーk')).toEqual(['apiーk', 'apiーK'])
    expect(matches('apiｰk')).toEqual(['apiｰK'])
    expect(matches('api')).toEqual(titles)
  } finally {
    await index.close()
  }
})

it('finds words written inside a path or before a full stop, after those written alone', async () => {
  const index = await openIndexOf([
    [['user', 'Open refundService.ts']],
    [['user', 'refund refund service: rounding is wrong in src/billing/refundService.ts:42']],
    // Has every piece of refundService.ts, but in two other files.
    [['user', 'Edited src/billing/refundService.js and src/index.ts']],
    [['user', 'We need a retry queue for the webhooks']],
    [['user', 'Add a retry queue.']],
    [['user', 'The queue will retry']],
    [
      ['user', 'Done'],
      ['tool', 'retry queue.']
    ],
    [
      ['user', 'See src/billing/refundService.ts'],
      ['tool', 'rounding in src/billing/refundService.ts']
    ]
  ])
  try {
    const ids = (query: string, scope: 'all' | 'conversation'): string[] =>
      index.engine.search({ query, scope }).hits.map((hit) => hit.sessionId)

    expect(ids('refundService.ts', 'conversation')).toEqual(['1', '8', '2'])
    expect(ids('retry queue', 'conversation')).toEqual(['4', '5'])
    expect(ids('rounding refundService.ts', 'conversation')).toEqual(['2', '1'])
  } finally {
    await index.close()
  }
})

it.each([
  {
    query: 'retry queue',
    first: 'The webhook jobs need a retry queue.',
    others: [
      'The queue should retry webhook 1 after a failure',
      'The queue should retry webhook 2 after a failure'
    ]
  },
  {
    query: 'refundService.ts',
    first: 'Rounding is wrong in src/billing/refundService.ts:42',
    others: ['refundService rounds down', 'Rename refundService']
  },
  {
    query: 'rounding refundService.ts',
    first: 'rounding is wrong in src/billing/refundService.ts:42',
    others: ['refundService.ts has a bug', 'rounding bug elsewhere']
  },
  {
    // The .js files are one letter away, but the path proves the typed name is no typo of theirs.
    query: 'refundService.ts',
    first: 'fails in src/billing/refundService.ts:42',
    others: ['Open refundService.js', 'Close refundService.js'],
    // They share only pieces, which this scope does not search.
    inConversation: 1
  }
])(
  'lists "$first" before the looser matches for "$query", and keeps those',
  async ({ query, first, others, inConversation = others.length + 1 }) => {
    const index = await openIndexOf([first, ...others].map((text) => [['user', text]]))
    try {
      const all = index.engine.search({ query, scope: 'all' }).hits
      const conversation = index.engine.search({ query, scope: 'conversation' }).hits

      expect([all.length, conversation.length]).toEqual([others.length + 1, inConversation])
      expect([all[0].sessionId, conversation[0].sessionId]).toEqual(['1', '1'])
      for (const hit of [...all, ...conversation]) {
        expect(hit.evidence?.snippet).toContain('[[')
      }
    } finally {
      await index.close()
    }
  }
)

it('quotes the message itself when only a piece of one of its words matches', async () => {
  const index = await openIndexOf([
    [['user', 'Moved useSessionStore into src/auth/session-store.ts to fix the login.']]
  ])
  try {
    const snippet = (query: string): string | undefined =>
      index.engine.search({ query }).hits[0]?.evidence?.snippet

    expect(snippet('login')).toBe(
      'Moved useSessionStore into src/auth/session-store.ts to fix the [[login.]]'
    )
    expect(snippet('session')).toBe(
      'Moved [[useSessionStore]] into [[src/auth/session-store.ts]] to fix the login.'
    )
    // The path holds the whole file name, so the hook that shares two pieces stays unmarked.
    expect(snippet('session-store.ts')).toBe(
      'Moved useSessionStore into [[src/auth/session-store.ts]] to fix the login.'
    )
  } finally {
    await index.close()
  }
})

it('quotes the message for an accented query, and never for brackets of its own', async () => {
  const index = await openIndexOf([
    [['user', 'We met at the corner/cafe.']],
    // This word is too long to quote.
    [['user', `[[note]] logout.${'+padding'.repeat(70)}`]]
  ])
  try {
    const snippet = (query: string): string | undefined =>
      index.engine.search({ query }).hits[0]?.evidence?.snippet

    expect(snippet('café')).toBe('We met at the [[corner/cafe.]]')
    expect(snippet('logout')).toContain('[[logout]]')
  } finally {
    await index.close()
  }
})

it('finds MCPServer by its pieces and by name, past newer chats full of those pieces', async () => {
  const common: Message = ['user', 'why is the server down and how do I start it']
  const index = await openIndexOf([
    [['user', 'Restart MCPServer after a crash']],
    Array.from({ length: 2001 }, () => common),
    [['user', 'mcp server mcp server']]
  ])
  try {
    const ids = (query: string, scope: 'all' | 'conversation'): string[] =>
      index.engine.search({ query, scope }).hits.map((hit) => hit.sessionId)

    expect(ids('server crash', 'all')).toEqual(['1'])
    for (const scope of ['all', 'conversation'] as const) {
      expect(ids('MCPServer', scope)).toEqual(['1'])
      expect(ids('why is the MCPServer slow', scope)).toEqual(['1'])
    }
  } finally {
    await index.close()
  }
})

it('finds a file name inside a very long path, and that path past newer chats with its folders', async () => {
  const path =
    '/Users/demo/workspaces/acme-billing/fix-rounding/services/billing/src/main/java/com/acme/billing/refund/service/RefundService.java'
  const index = await openIndexOf([
    [['user', `Look at ${path}`]],
    [['user', 'Open RefundService.java']],
    [['user', `Look at ${path.replace('RefundService', 'MyRefundService')}`]],
    Array.from({ length: 2001 }, (): Message => ['user', 'the billing service in src/main'])
  ])
  try {
    const ids = (query: string, scope: 'all' | 'conversation'): string[] =>
      index.engine.search({ query, scope }).hits.map((hit) => hit.sessionId)

    expect(ids('RefundService.java', 'conversation')).toEqual(['2', '1'])
    for (const scope of ['all', 'conversation'] as const) {
      expect(ids(`rounding ${path}`, scope)).toEqual(['1'])
    }
  } finally {
    await index.close()
  }
})
