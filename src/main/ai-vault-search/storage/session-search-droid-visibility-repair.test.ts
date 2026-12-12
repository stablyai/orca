import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openSessionSearchDatabase } from './session-search-schema'

it('rereads Droid search rows indexed with user_only/llm_only messages once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-droid-search-repair-'))
  const path = join(root, 'search.sqlite')
  let db = openSessionSearchDatabase(path)
  try {
    const session = db.prepare(
      'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
    )
    const file = db.prepare(
      'INSERT INTO files(path, byte_offset, mtime_ms, session_row_id) VALUES (?, 100, 1, ?)'
    )
    for (const [agent, source] of [
      ['droid', '/droid/s1.jsonl'],
      ['claude', '/claude/s1.jsonl']
    ]) {
      file.run(source, session.run(agent, source, source, 'title', 'resume').lastInsertRowid)
    }
    db.prepare('DELETE FROM meta WHERE key = ?').run('droid_visibility_files_version')
    db.close()
    db = openSessionSearchDatabase(path)
    expect(db.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()).toEqual([
      { path: '/claude/s1.jsonl', byte_offset: 100 },
      { path: '/droid/s1.jsonl', byte_offset: -1 }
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
