import { randomUUID } from 'node:crypto'
import {
  defaultHeavyCommandPolicy,
  heavyCommandWaitReason
} from '../../shared/host-workloads/heavy-command-policy'
import type {
  HeavyCommandJob,
  HeavyCommandKind,
  HeavyCommandPolicy,
  HeavyCommandPressure,
  HeavyCommandQueueStatus
} from '../../shared/host-workloads/heavy-command-types'
import type SyncDatabase from '../sqlite/sync-database'
import { HeavyCommandDatabase } from './heavy-command-database'
import type { HeavyCommandPaths } from './heavy-command-paths'
import { HEAVY_COMMAND_COLUMNS, readHeavyCommandRecord } from './heavy-command-record'
import { heavyCommandOwnerExited, type HeavyCommandOwner } from './heavy-command-owner'
import {
  discardStagedHeavyCommandPolicy,
  parseHeavyCommandPolicy,
  publishHeavyCommandPolicy,
  readSavedHeavyCommandPolicy,
  stageHeavyCommandPolicy
} from './heavy-command-policy-file'
import { isHeavyCommandPressure, unknownHeavyCommandPressure } from './heavy-command-pressure'

export type HeavyCommandLease = { id: string; token: string }

function records(db: SyncDatabase) {
  return db
    .prepare(`SELECT ${HEAVY_COMMAND_COLUMNS} FROM heavy_command_jobs ORDER BY sequence`)
    .all()
    .map(readHeavyCommandRecord)
}

function policy(db: SyncDatabase): HeavyCommandPolicy {
  const value = db.prepare('SELECT payload FROM heavy_command_policy WHERE id = 1').get()?.payload
  if (typeof value !== 'string') {
    throw new Error('The host has not initialized its command policy')
  }
  return parseHeavyCommandPolicy(JSON.parse(value))
}

function pressure(db: SyncDatabase): HeavyCommandPressure {
  const value = db.prepare('SELECT payload FROM heavy_command_pressure WHERE id = 1').get()?.payload
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : null
  return isHeavyCommandPressure(parsed) ? parsed : unknownHeavyCommandPressure()
}

function queueStatus(db: SyncDatabase): HeavyCommandQueueStatus {
  const settings = policy(db)
  const snapshot = pressure(db)
  let position = 0
  const jobs = records(db).map(({ job }) => ({
    ...job,
    position: job.state === 'queued' ? ++position : null
  }))
  const occupiedSlots = jobs.filter(
    (job) => job.state === 'starting' || job.state === 'running'
  ).length
  return {
    policy: settings,
    pressure: snapshot,
    jobs,
    occupiedSlots,
    runningCount: jobs.filter((job) => job.state === 'running').length,
    queuedCount: position,
    waitReason:
      settings.enabled && Date.now() - snapshot.collectedAt > 15_000
        ? 'unavailable'
        : heavyCommandWaitReason(settings, snapshot, occupiedSlots)
  }
}

export class HeavyCommandQueue {
  private constructor(
    readonly database: HeavyCommandDatabase,
    readonly paths: HeavyCommandPaths
  ) {}

  static async open(paths: HeavyCommandPaths): Promise<HeavyCommandQueue> {
    const database = await HeavyCommandDatabase.open(paths)
    const queue = new HeavyCommandQueue(database, paths)
    try {
      if (paths.policy !== null) {
        const saved = await readSavedHeavyCommandPolicy(paths.policy)
        await database.write((db) => {
          const current = db.prepare('SELECT payload FROM heavy_command_policy WHERE id = 1').get()
          const initial =
            saved ?? defaultHeavyCommandPolicy(unknownHeavyCommandPressure().totalMemoryBytes)
          if (!current || (saved && Number(saved.revision) > Number(policy(db).revision))) {
            db.prepare(
              'INSERT OR REPLACE INTO heavy_command_policy(id, payload) VALUES (1, ?)'
            ).run(JSON.stringify(initial))
          }
        })
      }
      policy(database.connection)
      return queue
    } catch (error) {
      database.close()
      throw error
    }
  }

  status(): HeavyCommandQueueStatus {
    return queueStatus(this.database.connection)
  }

  async configure(update: HeavyCommandPolicy): Promise<HeavyCommandQueueStatus> {
    const path = this.paths.policy
    if (path === null) {
      throw new Error('Only the execution host may change its command policy')
    }
    const checked = parseHeavyCommandPolicy(update)
    const next = { ...checked, revision: String(Number(checked.revision) + 1) }
    parseHeavyCommandPolicy(next)
    const staged = await stageHeavyCommandPolicy(path, next)
    try {
      await this.database.write(async (db) => {
        if (policy(db).revision !== checked.revision) {
          throw new Error('The host command settings changed; reload and try again')
        }
        if (!(await publishHeavyCommandPolicy(staged, path, () => true))) {
          throw new Error('The host command settings could not be saved')
        }
        db.prepare('UPDATE heavy_command_policy SET payload = ? WHERE id = 1').run(
          JSON.stringify(next)
        )
      })
    } finally {
      await discardStagedHeavyCommandPolicy(staged)
    }
    return this.status()
  }

  async enqueue(input: {
    owner: HeavyCommandOwner
    kind: HeavyCommandKind
    label: string
    cwd: string
    agentSessionId?: string
    terminalHandle?: string
  }): Promise<HeavyCommandLease> {
    const lease = { id: randomUUID(), token: randomUUID() }
    await this.database.write((db) => {
      if (records(db).length >= 256) {
        throw new Error('The host command queue is full; cancel unused queued commands')
      }
      db.prepare(`INSERT INTO heavy_command_jobs(id,owner_pid,owner_started_at,owner_marker,kind,label,cwd,agent_session_id,terminal_handle,queued_at,state,lease_token,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?,?)`).run(
        lease.id,
        input.owner.pid,
        input.owner.startedAtMs,
        input.owner.marker,
        input.kind,
        input.label.slice(0, 120),
        input.cwd,
        input.agentSessionId ?? null,
        input.terminalHandle ?? null,
        Date.now(),
        lease.token,
        Date.now()
      )
    })
    return lease
  }

  inheritedLease(lease: HeavyCommandLease): boolean {
    const row = this.database.connection
      .prepare(`SELECT state FROM heavy_command_jobs WHERE id = ? AND lease_token = ?`)
      .get(lease.id, lease.token)
    return row?.state === 'running' || row?.state === 'bypassed'
  }

  async admit(
    lease: HeavyCommandLease
  ): Promise<{ admitted: boolean; status: HeavyCommandQueueStatus; job: HeavyCommandJob }> {
    return this.database.write((db) => {
      const before = queueStatus(db)
      const record = records(db).find(
        (entry) => entry.job.id === lease.id && entry.leaseToken === lease.token
      )
      if (!record) {
        throw new Error('This command was removed from the host queue')
      }
      if (
        record.job.state === 'queued' &&
        (!before.policy.enabled ||
          (before.waitReason === null &&
            before.jobs.find((job) => job.state === 'queued')?.id === lease.id))
      ) {
        db.prepare(
          `UPDATE heavy_command_jobs SET state = 'starting', updated_at = ? WHERE id = ?`
        ).run(Date.now(), lease.id)
      }
      const status = queueStatus(db)
      const job = status.jobs.find((entry) => entry.id === lease.id)
      if (!job) {
        throw new Error('The command disappeared from the host queue')
      }
      return { admitted: job.state !== 'queued', status, job }
    })
  }

  async started(lease: HeavyCommandLease, pid: number): Promise<void> {
    await this.database.write((db) => {
      db.prepare(`UPDATE heavy_command_jobs SET state = CASE WHEN state = 'bypassed' THEN state ELSE 'running' END,
        process_pid = ?, started_at = ?, updated_at = ? WHERE id = ? AND lease_token = ? AND state IN ('starting','bypassed')`).run(
        pid,
        Date.now(),
        Date.now(),
        lease.id,
        lease.token
      )
    })
  }

  async heartbeat(lease: HeavyCommandLease): Promise<void> {
    await this.database.write((db) => {
      db.prepare(
        'UPDATE heavy_command_jobs SET updated_at = ? WHERE id = ? AND lease_token = ?'
      ).run(Date.now(), lease.id, lease.token)
    })
  }

  async release(lease: HeavyCommandLease): Promise<void> {
    await this.database.write((db) => {
      db.prepare('DELETE FROM heavy_command_jobs WHERE id = ? AND lease_token = ?').run(
        lease.id,
        lease.token
      )
    })
  }

  async control(id: string, action: 'bypass' | 'cancel'): Promise<HeavyCommandQueueStatus> {
    await this.database.write((db) => {
      const job = records(db).find((entry) => entry.job.id === id)?.job
      if (!job) {
        throw new Error('The command has already finished')
      }
      if (action === 'cancel') {
        if (job.state !== 'queued') {
          throw new Error('Stop a running command in its terminal')
        }
        db.prepare('DELETE FROM heavy_command_jobs WHERE id = ?').run(id)
      } else {
        db.prepare("UPDATE heavy_command_jobs SET state = 'bypassed' WHERE id = ?").run(id)
      }
    })
    return this.status()
  }

  async pruneExited(): Promise<void> {
    const now = Date.now()
    for (const record of records(this.database.connection)) {
      if (
        !(await heavyCommandOwnerExited(
          record.job.ownerPid,
          record.ownerMarker,
          record.updatedAt,
          now
        ))
      ) {
        continue
      }
      // Keep a slot while its launched process outlives a crashed wrapper.
      if (
        record.job.processPid !== null &&
        !(await heavyCommandOwnerExited(record.job.processPid, null, record.updatedAt, now))
      ) {
        continue
      }
      await this.database.write((db) => {
        db.prepare(
          'DELETE FROM heavy_command_jobs WHERE id = ? AND lease_token = ? AND updated_at = ?'
        ).run(record.job.id, record.leaseToken, record.updatedAt)
      })
    }
  }

  async samplePressure(collect: () => Promise<HeavyCommandPressure>): Promise<void> {
    const claim = randomUUID()
    const now = Date.now()
    const claimed = await this.database.write((db) => {
      if (now - pressure(db).collectedAt < 5_000) {
        return false
      }
      return (
        db
          .prepare(
            'UPDATE heavy_command_pressure SET claim = ?, claim_deadline = ? WHERE id = 1 AND claim_deadline < ?'
          )
          .run(claim, now + 10_000, now).changes !== 0
      )
    })
    if (!claimed) {
      return
    }
    try {
      const snapshot = await collect()
      await this.database.write((db) => {
        db.prepare(
          'UPDATE heavy_command_pressure SET payload = ?, claim = NULL, claim_deadline = 0 WHERE id = 1 AND claim = ?'
        ).run(JSON.stringify(snapshot), claim)
      })
    } catch (error) {
      await this.database.write((db) => {
        db.prepare(
          'UPDATE heavy_command_pressure SET claim = NULL, claim_deadline = 0 WHERE id = 1 AND claim = ?'
        ).run(claim)
      })
      throw error
    }
  }

  close(): void {
    this.database.close()
  }
}
