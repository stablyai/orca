import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  appendOpenCodeSqliteTurn,
  writeOpenCodeSqliteDatabase
} from '../../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  readOpenCodeTranscriptPage,
  readOpenCodeTranscriptSignal
} from './transcript-opencode-sqlite-query'
import { subscribeOpenCodeNativeChatTranscript } from './transcript-opencode-subscribe'

let dir: string | undefined

afterEach(() => {
  vi.useRealTimers()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

// Perf contract (PR #56604): while an OpenCode reply streams, each poll publishes the rewritten row alone.
// Before, every part write republished the whole chat window (300 to 2400 messages) once a second.
it('publishes one message per poll while an OpenCode reply streams', async () => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'orca-opencode-subscribe-'))
  const dbPath = join(dir, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    {
      id: 'session',
      turns: Array.from({ length: 40 }, (_, index) => ({
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        parts: [`turn ${index}`]
      }))
    }
  ])
  const db = new Database(dbPath)
  const stream = (messageId: string, text: string): void => {
    db.prepare(
      'UPDATE part SET data = ?, time_updated = time_updated + 1 WHERE message_id = ?'
    ).run(JSON.stringify({ type: 'text', text }), messageId)
  }
  const snapshot: NativeChatMessage[] = []
  const replaced: number[] = []
  const updated: NativeChatMessage[][] = []
  const appended: NativeChatMessage[][] = []
  const subscription = subscribeOpenCodeNativeChatTranscript(
    {
      agent: 'opencode',
      sessionId: 'session',
      resolvePollIntervalMs: 1,
      onInitialSnapshot: (messages) => snapshot.push(...messages),
      onReplace: (messages) => replaced.push(messages.length),
      onUpdate: (messages) => updated.push(messages),
      onAppend: (messages) => appended.push(messages)
    },
    undefined,
    {
      resolveDbPath: async () => dbPath,
      readSignal: async (path, sessionId) => readOpenCodeTranscriptSignal(path, sessionId),
      readPage: async (args) => readOpenCodeTranscriptPage(args)
    }
  )
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshot).toHaveLength(40)
    const reply = snapshot.at(-1)!

    for (const text of ['turn 39 and', 'turn 39 and more', 'turn 39 and more text']) {
      stream(reply.id, text)
      await vi.advanceTimersByTimeAsync(2)
    }
    expect(replaced).toEqual([])
    expect(appended).toEqual([])
    expect(updated.map((messages) => messages.map((message) => message.id))).toEqual([
      [reply.id],
      [reply.id],
      [reply.id]
    ])
    expect(updated.at(-1)![0]).toMatchObject({
      transcriptOffset: reply.transcriptOffset,
      blocks: [{ type: 'text', text: 'turn 39 and more text' }]
    })

    // A new turn landing beside a rewrite still arrives, after the rewrite, as its own append.
    stream(reply.id, 'turn 39 done')
    appendOpenCodeSqliteTurn(dbPath, 'session', { role: 'user', parts: ['next'] })
    await vi.advanceTimersByTimeAsync(2)
    expect(replaced).toEqual([])
    expect(updated.at(-1)).toMatchObject([
      { id: reply.id, blocks: [{ type: 'text', text: 'turn 39 done' }] }
    ])
    expect(appended).toMatchObject([[{ role: 'user', blocks: [{ type: 'text', text: 'next' }] }]])
  } finally {
    subscription.unsubscribe()
    db.close()
  }
})
