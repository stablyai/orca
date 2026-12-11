import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openSessionSearchDatabase } from './session-search-schema'

it('rereads Codex search rows titled by a context wrapper once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-search-repair-'))
  const path = join(root, 'search.sqlite')
  let db = openSessionSearchDatabase(path)
  try {
    const session = db.prepare(
      'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
    )
    const file = db.prepare(
      'INSERT INTO files(path, byte_offset, mtime_ms, session_row_id) VALUES (?, 100, 1, ?)'
    )
    for (const [agent, source, title] of [
      ['codex', '/codex/wrapped.jsonl', '# Files mentioned by the user: ## a.png: C:/a.png'],
      ['codex', '/codex/ide.jsonl', '# Context from my IDE setup: ## Active file: a.rs'],
      ['codex', '/codex/chrome.jsonl', '# Chrome tabs: - [Docs](https://example.com/docs)'],
      ['codex', '/codex/comment.jsonl', '<page-comment-context> The header overlaps the logo'],
      ['codex', '/codex/plain.jsonl', 'Explain # Files mentioned by the user:'],
      ['claude', '/claude/wrapped.jsonl', '# Files mentioned by the user: notes']
    ]) {
      file.run(source, session.run(agent, source, source, title, 'resume').lastInsertRowid)
    }
    db.prepare('DELETE FROM meta WHERE key = ?').run('codex_request_context_files_version')
    db.close()
    db = openSessionSearchDatabase(path)
    expect(db.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()).toEqual([
      { path: '/claude/wrapped.jsonl', byte_offset: 100 },
      { path: '/codex/chrome.jsonl', byte_offset: -1 },
      { path: '/codex/comment.jsonl', byte_offset: -1 },
      { path: '/codex/ide.jsonl', byte_offset: -1 },
      { path: '/codex/plain.jsonl', byte_offset: 100 },
      { path: '/codex/wrapped.jsonl', byte_offset: -1 }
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
