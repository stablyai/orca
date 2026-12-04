import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { createHwRunJobJournal } from './hw-run-job-journal'

it('never repeats an ambiguous claim or reassigns a bound Dispatch across database reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-hw-run-journal-'))
  const path = join(directory, 'jobs.db')
  const actor = { issuer: 'https://issuer.invalid/realms/test', subject: 'alfredo-lab' }
  const projectRef = 'a'.repeat(64)
  const request = { actor, projectRef, jobId: 'job_1', requestKey: 'one', description: 'first job' }
  const second = { ...request, jobId: 'job_2', requestKey: 'two', description: 'second job' }
  const receipt = { runId: 'run_1', taskId: 'task_1', dispatchId: 'ctx_1' }
  const firstConnection = new Database(path)
  let secondConnection: Database.Database | undefined
  try {
    const first = createHwRunJobJournal(firstConnection)
    secondConnection = new Database(path)
    const concurrent = createHwRunJobJournal(secondConnection)
    expect(first.claim(request)).toEqual({ state: 'claimed' })
    expect(concurrent.claim(request)).toEqual({ state: 'outcome_unknown' })
    expect(concurrent.ownedJob(request.jobId)).toBeUndefined()
    first.bind(request, receipt)
    expect(first.bindRecipient(request.jobId, 'target-one')).toBe(true)
    expect(concurrent.bindRecipient(request.jobId, 'target-two')).toBe(false)
    expect(first.claim(second)).toEqual({ state: 'claimed' })
    expect(first.bindRecipient(second.jobId, 'target-one')).toBe(false)
    expect(() => first.bind(second, { ...receipt, runId: 'run_2', taskId: 'task_2' })).toThrow()
    secondConnection.close()
    secondConnection = new Database(path)
    const reopened = createHwRunJobJournal(secondConnection)
    expect(reopened.claim(request)).toEqual({ state: 'bound', receipt })
    expect(reopened.ownedJob(request.jobId)).toEqual({ owner: actor, projectRef, receipt })
    expect(reopened.recipientKey(request.jobId)).toBe('target-one')
    expect(reopened.claim(second)).toEqual({ state: 'outcome_unknown' })
    expect(reopened.ownedJob(second.jobId)).toBeUndefined()
    expect(() => reopened.claim({ ...request, description: 'changed' })).toThrow()
    expect(() => reopened.claim({ ...request, jobId: 'job_3' })).toThrow()
    expect(() => reopened.claim({ ...request, actor: { ...actor, subject: 'other' } })).toThrow()
  } finally {
    firstConnection.close()
    secondConnection?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
