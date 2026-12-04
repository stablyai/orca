import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { RexPrivateJournal } from './rex-private-journal'
import { randomUUID } from 'node:crypto'
import { RexRetirementJournal } from './rex-retirement-journal'
import { rexRetirementObservation } from './rex-retirement-evidence'
import type { RexSessionRecord } from './rex-session-record'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'

const row: ProcessTableRow = { pid: 123, ppid: 1, pgid: 123, startedAt: 'Fri Nov 27 09:00:00 2026' }

describe('Rex termination evidence', () => {
  it('distinguishes live, reaped, zombie, reused and ambiguous PID evidence', () => {
    const expected = [{ pid: row.pid, startedAt: row.startedAt }]
    expect(rexRetirementObservation(expected, [row])).toBe(false)
    expect(rexRetirementObservation(expected, [])).toBe(true)
    expect(rexRetirementObservation(expected, [{ ...row, zombie: true }])).toBe(true)
    expect(
      rexRetirementObservation(expected, [{ ...row, startedAt: 'Fri Nov 27 09:01:00 2026' }])
    ).toBe(true)
    expect(
      rexRetirementObservation(expected, [
        { ...row, zombie: true },
        { ...row, startedAt: 'other' }
      ])
    ).toBe(false)
    expect(
      rexRetirementObservation(
        [...expected, { pid: 124, startedAt: row.startedAt }],
        [{ ...row, pid: 124 }]
      )
    ).toBe(false)
  })
  it.skipIf(process.platform === 'win32')(
    'permits only the exact released attempt to be reconciled while the owner lives',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-retire-release-'))
      try {
        const record: RexSessionRecord = {
          version: 1,
          backend: 'rex-local',
          id: `rex-${randomUUID()}`,
          incarnationId: randomUUID(),
          sessionId: `session:${randomUUID()}`,
          blockId: `block:${randomUUID()}`,
          server: { host_id: 'fixture', instance_id: 'fixture' },
          rootPid: 123,
          cwd: '/tmp'
        }
        const owner = new RexRetirementJournal(directory)
        const other = new RexRetirementJournal(directory)
        const pending = await owner.reserve(record, [])
        const settle = async () => {
          await other.remove(record)
          return true
        }
        expect(await other.recover(record, settle)).toBe(false)
        await owner.releaseAttempt(record, { ...pending, attempt: randomUUID() })
        expect(await other.recover(record, settle)).toBe(false)
        await owner.releaseAttempt(record, pending)
        const result = await Promise.all([
          other.recover(record, settle),
          owner.recover(record, settle)
        ])
        expect(result.filter(Boolean)).toHaveLength(1)
        expect(await owner.read(record)).toBeNull()
        expect(
          await new RexPrivateJournal(join(directory, 'retirement-released')).listNames()
        ).toEqual([])
        const fresh = await owner.reserve(record, [])
        await owner.releaseAttempt(record, pending)
        expect(await other.recover(record, settle)).toBe(false)
        await owner.releaseAttempt(record, fresh)
        expect(await other.recover(record, settle)).toBe(true)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'recovers an abandoned retirement claim exclusively',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-retirement-recovery-'))
      try {
        const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
        const pid = child.pid
        if (!pid) {
          throw new Error('No child PID')
        }
        await once(child, 'exit')
        const record: RexSessionRecord = {
          version: 1,
          backend: 'rex-local',
          id: `rex-${randomUUID()}`,
          incarnationId: randomUUID(),
          sessionId: `session:${randomUUID()}`,
          blockId: `block:${randomUUID()}`,
          server: { host_id: 'fixture', instance_id: 'fixture' },
          rootPid: 123,
          cwd: '/tmp'
        }
        const journal = new RexRetirementJournal(directory)
        const evidence = new RexPrivateJournal(join(directory, 'retirements'))
        const claims = new RexPrivateJournal(join(directory, 'retirement-recovery'))
        const key = `retire-${record.incarnationId}.json`
        await evidence.publish(key, {
          version: 1,
          incarnationId: record.incarnationId,
          ownerPid: pid,
          identities: []
        })
        await claims.publish(key, { ownerPid: pid })
        const results = await Promise.all(
          [journal, new RexRetirementJournal(directory)].map((j) =>
            j.recover(record, async () => {
              await j.remove(record)
              return true
            })
          )
        )
        expect(results.filter(Boolean)).toHaveLength(1)
        expect(await journal.read(record)).toBeNull()
        expect(await claims.listNames()).toEqual([])
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
  it.skipIf(process.platform === 'win32')(
    'reserves once across controllers and retains unknown outcome until explicit resolution',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-retirement-test-'))
      try {
        const record: RexSessionRecord = {
          version: 1,
          backend: 'rex-local',
          id: `rex-${randomUUID()}`,
          incarnationId: randomUUID(),
          sessionId: `session:${randomUUID()}`,
          blockId: `block:${randomUUID()}`,
          server: { host_id: 'test', instance_id: 'test' },
          rootPid: 123,
          cwd: '/tmp'
        }
        const a = new RexRetirementJournal(directory),
          b = new RexRetirementJournal(directory)
        const attempts = await Promise.allSettled([
          a.reserve(record, [row]),
          b.reserve(record, [row])
        ])
        expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
        expect((await b.read(record))?.identities).toEqual([
          { pid: row.pid, startedAt: row.startedAt }
        ])
        await expect(b.assertAvailable(record)).rejects.toThrow('termination outcome unknown')
        await b.assertAvailable({ ...record, incarnationId: randomUUID() })
        await b.remove(record)
        expect(await a.read(record)).toBeNull()
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
})
