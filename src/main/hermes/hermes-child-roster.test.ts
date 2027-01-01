import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { HERMES_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/hermes-child-sessions'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import { AcpHistoryJournalOverlay } from '../acp/history/acp-history-journal-overlay'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { parseHermesSubagentsReadResult } from '../foreign-sqlite-readers/hermes-subagents-result'
import { readHermesSubagents } from '../foreign-sqlite-readers/readers/hermes-subagents'
import { createProviderTimelineAssembler } from '../native-chat/agent-session-timeline/provider-timeline-assembler'
import SyncDatabase from '../sqlite/sync-database'
import { HermesChildRoster } from './hermes-child-roster'

it('keeps a reused child tool ID after compaction without duplicating the copied call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-calls-'))
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  const overlay = new AcpHistoryJournalOverlay()
  const timeline = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat',
    agent: 'hermes',
    generation: 'gen',
    namespace: 'root'
  })
  try {
    const translator = new AcpTimelineTranslator({ sessionId: 'root', dialect: HERMES_ACP_DIALECT })
    const roster = new HermesChildRoster('root', (payload) => {
      for (const event of translator.notification(HERMES_CHILD_UPDATE_METHOD, payload, 1001)) {
        timeline.apply(event)
      }
    })
    const poll = (): void => {
      const snapshot = readHermesSubagents({
        dbPath,
        parentSessionId: 'root',
        messageCursors: roster.messageCursors
      })
      roster.applySnapshot(parseHermesSubagentsReadResult(snapshot)!.children[0]!, false)
    }
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT,
        model_config TEXT, started_at REAL, ended_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, message_uid TEXT,
        content TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, active INTEGER DEFAULT 1);
      INSERT INTO sessions (id, source, started_at) VALUES ('root', 'acp', 1000);
      INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
        VALUES ('child', 'subagent', 'root', '{"_delegate_from":"root","_subagent_id":"sa-0-aaaaaaaa"}', 1001);
    `)
    const call =
      db.prepare(`INSERT INTO messages (session_id, role, message_uid, tool_calls, timestamp)
        VALUES ('child', 'assistant', ?, '[{"id":"call_0","function":{"name":"read_file"}}]', 1002)`)
    const result =
      db.prepare(`INSERT INTO messages (session_id, role, tool_call_id, content, timestamp)
        VALUES ('child', 'tool', 'call_0', ?, 1003)`)

    call.run('first')
    result.run('before')
    poll()
    // A retained pair is written to new row IDs before the next invocation.
    db.exec('UPDATE messages SET active = 0')
    call.run('first')
    result.run('before')
    call.run('second')
    poll()
    // The child temporarily disappears before the result reaches the observer.
    roster.reconcileMissing(new Set())
    // A timed-out child can save its last result after its session has ended.
    db.exec("UPDATE sessions SET ended_at = 1003 WHERE id = 'child'")
    poll()
    result.run('after')
    poll()

    const tools = overlay
      .created()
      .map((item) => item.body)
      .filter((item) => item.kind === 'tool-call')
    expect(tools).toMatchObject([
      { name: 'read_file', state: 'completed', output: { head: 'before' } },
      { name: 'read_file', state: 'completed', output: { head: 'after' } }
    ])
  } finally {
    timeline.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
