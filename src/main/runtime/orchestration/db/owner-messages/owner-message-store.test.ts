import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

describe('owner message columns', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-owner-messages-'))
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it('keeps messages from a table made before the agent and model were noted', () => {
    const path = join(directory, 'orchestration.db')
    new OrchestrationDb(path).close()
    const old = new Database(path)
    old.exec(`ALTER TABLE owner_messages DROP COLUMN agent;
      ALTER TABLE owner_messages DROP COLUMN model;
      INSERT INTO owner_messages (id, kind, title, created_at) VALUES ('note_old', 'note', 'Old', 1)`)
    old.close()

    const db = new OrchestrationDb(path)
    db.ownerMessages.add(
      {
        worktreeId: null,
        paneKey: null,
        orcaSessionId: null,
        processIncarnation: null,
        launchTokenHash: null,
        askerHost: null
      },
      { kind: 'note', title: 'New', body: '', agent: 'claude', model: 'claude-opus-5-5' }
    )

    expect(db.ownerMessages.listOpen()).toMatchObject([
      { title: 'Old', agent: null, model: null },
      { title: 'New', agent: 'claude', model: 'claude-opus-5-5' }
    ])
    db.close()
  })
})
