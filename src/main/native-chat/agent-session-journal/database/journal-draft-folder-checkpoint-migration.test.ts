import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'

it('retires draft folder snapshots atomically and preserves Git refs across a downgrade', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-folder-migration-'))
  try {
    const filename = await initializeJournalDomainDatabase(root)
    const secret = 'fixture-private-key-024839'
    const draft = new Database(filename)
    draft.exec(`ALTER TABLE journal_rewind_checkpoints ADD COLUMN folder_baseline TEXT;
      CREATE VIEW draft_fixture_blocker AS SELECT folder_baseline FROM journal_rewind_checkpoints`)
    const insert = draft.prepare(`INSERT INTO journal_rewind_checkpoints
      (session_id, item_id, checkpoint_ref, cwd, git_common_dir, status, captured_at, folder_baseline)
      VALUES ('session', ?, ?, '/workspace', ?, ?, 123, ?)`)
    insert.run('folder', '', null, 'folder-ready', secret.repeat(500))
    insert.run('folder-debt', '', null, 'deleting', secret)
    insert.run('git', 'refs/orca/real', '/repo/.git', 'ready', secret)
    insert.run('unknown-debt', 'refs/orca/debt', null, 'deleting', null)
    draft.close()

    expect(() => openJournalDomainDatabase(filename)).toThrow(/draft_fixture_blocker/)
    const retry = new Database(filename)
    expect(retry.prepare('SELECT count(*) AS n FROM journal_rewind_checkpoints').get()).toEqual({
      n: 4
    })
    retry.exec('DROP VIEW draft_fixture_blocker')
    retry.close()

    for (let launch = 0; launch < 2; launch++) {
      const { db, readOnly } = openJournalDomainDatabase(filename)
      try {
        expect(readOnly).toBe(false)
        expect(db.pragma('user_version', { simple: true })).toBe(2)
        expect(
          db
            .prepare(
              'SELECT item_id, checkpoint_ref, git_common_dir, status FROM journal_rewind_checkpoints ORDER BY item_id'
            )
            .all()
        ).toEqual([
          {
            item_id: 'git',
            checkpoint_ref: 'refs/orca/real',
            git_common_dir: '/repo/.git',
            status: 'ready'
          },
          {
            item_id: 'unknown-debt',
            checkpoint_ref: 'refs/orca/debt',
            git_common_dir: null,
            status: 'deleting'
          }
        ])
        expect(
          db
            .prepare(
              "SELECT name FROM pragma_table_info('journal_rewind_checkpoints') WHERE name='folder_baseline'"
            )
            .get()
        ).toBeUndefined()
        if (launch === 0) {
          // The intermediate writer added its column on open, including after a downgrade.
          db.exec(`ALTER TABLE journal_rewind_checkpoints ADD COLUMN folder_baseline TEXT;
            INSERT INTO journal_rewind_checkpoints
              (session_id,item_id,checkpoint_ref,cwd,status,captured_at,folder_baseline)
            VALUES ('session','after-downgrade','','/workspace','folder-ready',456,'downgrade fixture')`)
        }
      } finally {
        db.close()
      }
    }
    expect(readFileSync(filename).includes(Buffer.from(secret))).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
