// Adapted from Vyacheslav Scherbinin (@gentslava), stablyai/orca#62611 at 259fc92, MIT.
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export class HeavyCommandQueue {
  #db = new DatabaseSync(':memory:')

  constructor() {
    this.#db.exec(`
      CREATE TABLE heavy_command_jobs (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        agent_session_id TEXT NOT NULL,
        queued_at REAL NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued', 'starting', 'running')),
        lease_token TEXT NOT NULL
      ) STRICT;
    `)
  }

  enqueue(bot, now) {
    const lease = { id: randomUUID(), token: randomUUID() }
    const { changes } = this.#db
      .prepare(`
      INSERT INTO heavy_command_jobs(id,agent_session_id,queued_at,state,lease_token)
      SELECT ?,?,?,'queued',? WHERE (SELECT count(*) FROM heavy_command_jobs) < 256
    `)
      .run(lease.id, bot, now, lease.token)
    if (!changes) {
      throw new Error('The host command queue is full')
    }
    return lease
  }

  jobs() {
    return this.#db
      .prepare(`
      SELECT id, agent_session_id AS bot, queued_at AS queuedAt, state
      FROM heavy_command_jobs ORDER BY sequence
    `)
      .all()
  }

  admit(select) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const jobs = this.jobs()
      const lease =
        jobs.length && jobs.every((job) => job.state === 'queued') ? select(jobs) : undefined
      if (lease) {
        this.#transition(lease, 'queued', 'starting')
      }
      this.#db.exec('COMMIT')
      return lease
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #transition(lease, from, to) {
    const { changes } = this.#db
      .prepare('UPDATE heavy_command_jobs SET state=? WHERE id=? AND lease_token=? AND state=?')
      .run(to, lease.id, lease.token, from)
    if (changes !== 1) {
      throw new Error('Lost command reservation')
    }
  }

  started(lease) {
    this.#transition(lease, 'starting', 'running')
  }

  release(lease) {
    return this.#db
      .prepare('DELETE FROM heavy_command_jobs WHERE id=? AND lease_token=?')
      .run(lease.id, lease.token).changes
  }

  close() {
    this.#db.close()
  }
}
