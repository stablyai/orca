import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { readSavedClaudeMessageId } from './journal-sql-claude-identities'

const hasSqliteCli = spawnSync('sqlite3', ['--version'], { stdio: 'ignore' }).status === 0
const chat = ['chat', 'epoch'] as const
const candidates = Array.from({ length: 96 }, (_, index) => `claude:provider:reply-${index}`)

// #54526: first-turn recovery seeks the requested keys without walking unrelated journal rows.
it.each([
  { name: 'one saved root reply', saved: 'claude:provider:reply-90' },
  { name: 'no saved root reply', saved: undefined }
])('keeps SQLite VM steps flat with $name', ({ saved }) => {
  const measure = (count: number) => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-claude-message-probe-'))
    const filename = join(directory, 'journal.db')
    const { db } = openJournalDomainDatabase(filename)
    try {
      db.exec(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<${count})
        INSERT INTO journal_items
          (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
           owner_fence, hidden, root, kind, payload_json)
        SELECT 'chat', 'epoch', CASE n%3
          WHEN 0 THEN 'orca:prompt-'||n WHEN 1 THEN 'claude:provider:tool-'||n
          ELSE 'claude:other-session:reply-'||n END,
          n,1,n,0,1,0,1,CASE WHEN n%3=1 THEN 'tool-call' ELSE 'message' END,'{}' FROM rows`)
      const insert = db.prepare(`INSERT INTO journal_items
        (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
         owner_fence, hidden, root, kind, payload_json) VALUES ('chat','epoch',?,1,1,1,0,1,?,?,?,'{}')`)
      insert.run('claude:provider:reply-0', 1, 1, 'message')
      insert.run('claude:provider:reply-1', 0, 0, 'message')
      insert.run('claude:provider:reply-2', 0, 1, 'tool-call')
      if (saved) {
        insert.run(saved, 0, 1, 'message')
      }

      const vmSteps: number[] = []
      for (const analyzed of [false, true]) {
        if (analyzed) {
          db.exec('ANALYZE')
        }
        const prepare = vi.spyOn(db, 'prepare')
        expect(readSavedClaudeMessageId(db, chat, candidates)).toBe(saved)
        const sql = prepare.mock.calls[0]![0]
        prepare.mockRestore()
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...chat, ...candidates)
        expect(plan.map((row) => row.detail)).toEqual([
          expect.stringMatching(
            /SEARCH journal_items USING INDEX .* \(session_id=\? AND epoch=\? AND item_id=\?\)/
          )
        ])
        if (hasSqliteCli) {
          // Bind the same fixture to the production SQL for the CLI's execution counter.
          const binds = [...chat, ...candidates].values()
          const query = sql.replaceAll('?', () => `'${binds.next().value}'`)
          const output = execFileSync('sqlite3', ['-batch', '-bail', filename], {
            input: `.stats vmstep\n${query};\n`,
            encoding: 'utf8'
          })
          const steps = Number(/VM-steps:\s*(\d+)/.exec(output)?.[1])
          expect(steps).toBeGreaterThan(0)
          expect(steps).toBeLessThan(1_500)
          vmSteps.push(steps)
        }
      }
      return vmSteps
    } finally {
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  }

  const baseline = measure(2_000)
  expect(measure(20_000)).toEqual(baseline)
  if (hasSqliteCli) {
    expect(baseline).toHaveLength(2)
    console.info('Claude message probe VM steps (before and after ANALYZE)', baseline)
  }
})
