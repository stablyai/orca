import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../../src/main/native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../../src/main/native-chat/agent-session-journal/database/journal-text-tail-schema'

it('publishes only the selected cleared segment and never replaces an existing reference', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cleared-'))
  try {
    const file = join(root, 'agent-session-domain.db')
    const db = new DatabaseSync(file)
    try {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      db.exec(`
        INSERT INTO agent_session_records(session_id,record_json)
          VALUES ('a','{"provider":"antigravity","location":{"executionHostId":"local"}}');
        INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES ('a','w','e');
      `)
      const insert = db.prepare(`INSERT INTO journal_items(
        session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        kind,context_clear,message_role,hidden,payload_json
      ) VALUES ('a','e',?,?,1,?,0,1,?,?,?,?,?)`)
      for (const [i, text] of ['older', null, 'selected', 'hidden', null, 'active'].entries()) {
        const n = i + 1
        const kind = text ? 'message' : 'status'
        insert.run(
          String(n),
          n,
          n,
          kind,
          Number(!text),
          'user',
          Number(text === 'hidden'),
          JSON.stringify({
            observedAt: n,
            body: { kind, role: 'user', blocks: [{ type: 'text', text }] }
          })
        )
      }
    } finally {
      db.close()
    }
    const before = readFileSync(file)
    const publish = () =>
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('./cleared-history.mjs', import.meta.url)),
          file,
          'reference',
          'a',
          'e',
          '5'
        ],
        { encoding: 'utf8', stdio: 'pipe' }
      )
    const { path } = JSON.parse(publish())
    expect(publish).toThrow()
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_REQUEST>selected</USER_REQUEST>',
      created_at: '1970-01-01T00:00:00.003Z'
    })
    expect(readFileSync(file).equals(before)).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('reads a streamed tail saved after the folded payload revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cleared-'))
  try {
    const file = join(root, 'agent-session-domain.db')
    const db = new DatabaseSync(file)
    try {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      ensureJournalTextTailTable(db)
      // An unfolded append moves the row's revision to the tail's seq; the payload keeps its own.
      db.exec(`
        INSERT INTO agent_session_records(session_id,record_json)
          VALUES ('a','{"provider":"antigravity","location":{"executionHostId":"local"}}');
        INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES ('a','w','e');
        INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,
          owner_fence,kind,context_clear,message_role,hidden,payload_json) VALUES
          ('a','e','1',1,2,1,0,1,'message',0,'assistant',0,
            '{"revision":1,"observedAt":1,"body":{"kind":"message","role":"assistant","blocks":[{"type":"text","text":"Hello"}]}}'),
          ('a','e','2',2,1,2,0,1,'status',1,'user',0,'{"revision":1,"observedAt":2,"body":{"kind":"status"}}');
        INSERT INTO journal_text_tail(session_id,epoch,item_id,seq,text,saved_chars,folded_chars,
          saved_hash,skeleton) VALUES ('a','e','1',2,' world',11,5,'h','s');
      `)
    } finally {
      db.close()
    }
    const output = execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('./cleared-history.mjs', import.meta.url)),
        file,
        'read',
        'a',
        'e',
        '2'
      ],
      { encoding: 'utf8', stdio: 'pipe' }
    )
    expect(JSON.parse(output)).toEqual({ observedAt: 1, role: 'assistant', text: 'Hello world' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
