import { expect, it } from 'vitest'
import { spawnSuspendedChildInJob } from './windows-job-suspended-child'

it('reports one child error when all three startup pipes are missing', async () => {
  const spawned = spawnSuspendedChildInJob(
    {
      createKillOnCloseJob: () => ({}),
      assignProcessToJob: () => true,
      isProcessInJob: () => true,
      terminateJob: () => true,
      spawnSuspendedWithJobList: () => ({
        ok: true,
        pid: 1234,
        process: {},
        assigned: true,
        brokeAway: false
      }),
      resumeSpawned: () => true,
      terminateSpawned: () => true
    },
    {},
    { program: process.execPath },
    { requireNestedJob: true }
  )
  if (!spawned) {
    throw new Error('Expected a suspended child')
  }
  const errors: Error[] = []
  spawned.child.on('error', (error) => errors.push(error))
  await Promise.all(
    spawned.child.stdio.map(
      (stream) => new Promise<void>((resolve) => stream?.once('close', resolve))
    )
  )
  expect(errors).toHaveLength(1)
})

it.each([
  ['search', 2],
  ['create-process', 267]
] as const)('reports a missing path at %s as ENOENT like libuv', (step, code) => {
  const launch = () =>
    spawnSuspendedChildInJob(
      {
        createKillOnCloseJob: () => ({}),
        assignProcessToJob: () => true,
        isProcessInJob: () => true,
        terminateJob: () => true,
        spawnSuspendedWithJobList: () => ({ ok: false, step, code }),
        resumeSpawned: () => true,
        terminateSpawned: () => true
      },
      {},
      { program: process.execPath },
      { requireNestedJob: true }
    )
  expect(launch).toThrow(expect.objectContaining({ code: 'ENOENT' }))
})
