import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openSessionSearchDatabase } from './session-search-schema'

it('rereads Claude search rows indexed with the synthetic "No response requested." reply once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-synthetic-reply-repair-'))
  const path = join(root, 'search.sqlite')
  let db = openSessionSearchDatabase(path)
  try {
    const session = db.prepare(
      'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
    )
    const file = db.prepare(
      'INSERT INTO files(path, byte_offset, mtime_ms, session_row_id) VALUES (?, 100, 1, ?)'
    )
    const message = db.prepare("INSERT INTO messages(session_row_id, role) VALUES (?, 'assistant')")
    const text = db.prepare(
      "INSERT INTO messages_fts(rowid, user_text, assistant_text, tool_text, identifiers) VALUES (?, '', ?, '', '')"
    )
    for (const [agent, source, assistantText] of [
      ['claude', '/claude/synthetic.jsonl', 'No response requested.'],
      ['claude', '/claude/quoted.jsonl', 'It said No response requested. and stopped'],
      ['codex', '/codex/synthetic.jsonl', 'No response requested.']
    ]) {
      const sessionRowId = session.run(agent, source, source, 'title', 'resume').lastInsertRowid
      file.run(source, sessionRowId)
      text.run(message.run(sessionRowId).lastInsertRowid, assistantText)
    }
    db.prepare('DELETE FROM meta WHERE key = ?').run('claude_synthetic_reply_files_version')
    db.close()
    db = openSessionSearchDatabase(path)
    expect(db.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()).toEqual([
      { path: '/claude/quoted.jsonl', byte_offset: 100 },
      { path: '/claude/synthetic.jsonl', byte_offset: -1 },
      { path: '/codex/synthetic.jsonl', byte_offset: 100 }
    ])
    db.prepare('UPDATE files SET byte_offset = 200').run()
    db.close()
    db = openSessionSearchDatabase(path)
    expect(db.prepare('SELECT DISTINCT byte_offset FROM files').all()).toEqual([
      { byte_offset: 200 }
    ])
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})
