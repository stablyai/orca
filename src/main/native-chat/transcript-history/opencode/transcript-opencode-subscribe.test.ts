import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { writeOpenCodeSqliteDatabase } from '../../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptPage } from '../../../../shared/native-chat/transcript/streaming/native-chat-transcript-frames'
import type { OpenCodeTranscriptDeps } from './transcript-opencode'
import {
  readOpenCode2TranscriptPage,
  readOpenCode2TranscriptSignal
} from './transcript-opencode2-sqlite'
import {
  readOpenCodeTranscriptPage,
  readOpenCodeTranscriptSignal
} from './transcript-opencode-sqlite-query'
import { subscribeOpenCodeNativeChatTranscript } from './transcript-opencode-subscribe'

let tempDir: string | undefined

afterEach(() => {
  vi.useRealTimers()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

it('recovers a transcript gap with a pageable replacement and continues appending', async () => {
  vi.useFakeTimers()
  const db = new Database(':memory:')
  let subscription: ReturnType<typeof subscribeOpenCodeNativeChatTranscript> | undefined
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY);
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
        seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      INSERT INTO session_v2 VALUES ('session');
    `)
    const insert = (sequence: number) =>
      db
        .prepare("INSERT INTO session_message VALUES (?, 'session', 'user', ?, ?, ?, ?)")
        .run(
          `msg-${sequence}`,
          sequence,
          sequence,
          sequence,
          JSON.stringify({ text: `message ${sequence}` })
        )
    const deps: OpenCodeTranscriptDeps = {
      resolveDbPath: async () => ':memory:',
      readSignal: async (_path, sessionId) => readOpenCode2TranscriptSignal(db, sessionId),
      readPage: async (args) => readOpenCode2TranscriptPage(db, args)
    }
    const snapshots: NativeChatMessage[] = []
    const replacements: NativeChatTranscriptPage[] = []
    const appended: NativeChatMessage[] = []
    insert(1)
    subscription = subscribeOpenCodeNativeChatTranscript(
      {
        agent: 'opencode',
        sessionId: 'session',
        resolvePollIntervalMs: 1,
        onInitialSnapshot: (messages) => snapshots.push(...messages),
        onReplace: (messages, hasMore, beforeOffset) =>
          replacements.push({ messages, hasMore, beforeOffset }),
        onAppend: (messages) => appended.push(...messages)
      },
      undefined,
      deps
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshots.map((message) => message.id)).toEqual(['opencode:msg-1'])

    for (let sequence = 2; sequence <= 2501; sequence++) {
      insert(sequence)
    }
    await vi.advanceTimersByTimeAsync(3)
    const replacement = replacements.at(-1)
    expect(replacement).toMatchObject({ hasMore: true, beforeOffset: 102 })
    expect(replacement?.messages[0]).toMatchObject({
      id: 'opencode:msg-102',
      transcriptOffset: 102
    })
    expect(replacement?.messages.at(-1)).toMatchObject({
      id: 'opencode:msg-2501',
      transcriptOffset: 2501
    })

    insert(2502)
    await vi.advanceTimersByTimeAsync(1)
    expect(appended).toMatchObject([
      { id: 'opencode:msg-2502', blocks: [{ type: 'text', text: 'message 2502' }] }
    ])
  } finally {
    subscription?.unsubscribe()
    db.close()
  }
})

it('replaces the window when a rewrite cannot be an in-place update', async () => {
  vi.useFakeTimers()
  tempDir = mkdtempSync(join(tmpdir(), 'orca-opencode-subscribe-'))
  const dbPath = join(tempDir, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    {
      id: 'session',
      turns: [
        { role: 'user', parts: ['question'] },
        { role: 'assistant', parts: [{ type: 'reasoning', text: 'thinking' }] }
      ]
    }
  ])
  const db = new Database(dbPath)
  const deps: OpenCodeTranscriptDeps = {
    resolveDbPath: async () => dbPath,
    readSignal: async (path, sessionId) => readOpenCodeTranscriptSignal(path, sessionId),
    readPage: async (args) => readOpenCodeTranscriptPage(args)
  }
  const watch = (takesUpdates: boolean) => {
    const frames: { snapshot: NativeChatMessage[]; replaced: string[][]; updated: number } = {
      snapshot: [],
      replaced: [],
      updated: 0
    }
    const subscription = subscribeOpenCodeNativeChatTranscript(
      {
        agent: 'opencode',
        sessionId: 'session',
        resolvePollIntervalMs: 1,
        onInitialSnapshot: (messages) => frames.snapshot.push(...messages),
        onReplace: (messages) =>
          frames.replaced.push(
            messages.map((message) => `${message.role}:${JSON.stringify(message.blocks)}`)
          ),
        ...(takesUpdates ? { onUpdate: () => void (frames.updated += 1) } : {}),
        onAppend: () => {}
      },
      undefined,
      deps
    )
    return { frames, subscription }
  }
  const updating = watch(true)
  const legacy = watch(false)
  try {
    await vi.advanceTimersByTimeAsync(0)
    const reply = updating.frames.snapshot.at(-1)!
    expect(reply.role).toBe('reasoning')
    const question = 'user:[{"type":"text","text":"question"}]'

    // A subscriber without updates still sees a rewritten row within one poll.
    db.prepare(
      'UPDATE part SET data = ?, time_updated = time_updated + 1 WHERE message_id = ?'
    ).run(JSON.stringify({ type: 'reasoning', text: 'thinking harder' }), reply.id)
    await vi.advanceTimersByTimeAsync(2)
    const rethought = 'reasoning:[{"type":"text","text":"thinking harder"}]'
    expect(legacy.frames.replaced).toEqual([[question, rethought]])
    expect(updating.frames).toMatchObject({ replaced: [], updated: 1 })

    // An answer joining the reasoning splits one row into two ids; an update may not add a row.
    db.prepare(
      `INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
       VALUES ('answer', ?, 'session', 9, 9, ?)`
    ).run(reply.id, JSON.stringify({ type: 'text', text: 'answer' }))
    await vi.advanceTimersByTimeAsync(2)
    const answer = 'assistant:[{"type":"text","text":"answer"}]'
    expect(updating.frames.replaced).toEqual([[question, rethought, answer]])

    // A deleted part is a removal, never an update.
    db.prepare("DELETE FROM part WHERE id = 'answer'").run()
    await vi.advanceTimersByTimeAsync(2)
    expect(updating.frames.replaced.at(-1)).toEqual([question, rethought])
    expect(updating.frames.updated).toBe(1)
  } finally {
    updating.subscription.unsubscribe()
    legacy.subscription.unsubscribe()
    db.close()
  }
})
