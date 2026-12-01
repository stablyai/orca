import { describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ terminated: 0, released: 0 }))

vi.mock('../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => true,
    isProcessInJob: () => true,
    terminateJob: () => {
      calls.terminated += 1
      return true
    },
    releaseJob: () => {
      calls.released += 1
      return true
    }
  })
}))
vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: () => null,
  readWindowsProcessIdentityTableFresh: async () => []
}))

import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { ProviderRelayWindowsJobs } from './provider-relay-windows-jobs'

function adopted(closeRequested: boolean): {
  jobs: ProviderRelayWindowsJobs
  managed: ManagedProviderProcess
} {
  calls.terminated = 0
  calls.released = 0
  // An exited agent whose relay no app has collected: not live, not stopped by Orca.
  const relay = {
    stdoutEnded: true,
    live: false,
    attachedClientId: null,
    closeRequested,
    close: async () => {}
  }
  const jobs = new ProviderRelayWindowsJobs('win32', new Map([['r1', relay]]))
  const job = jobs.create()
  if (!job || job === 'unavailable') {
    throw new Error('expected a job')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout's end state.
  const managed = {
    exitPromise: Promise.resolve(),
    child: { pid: 7, stdout: { readableEnded: true, destroyed: true } }
  } as unknown as ManagedProviderProcess
  jobs.adopt('r1', job, managed, () => {})
  return { jobs, managed }
}

async function retired(closeRequested: boolean): Promise<void> {
  const { jobs, managed } = adopted(closeRequested)
  jobs.retire('r1')
  await managed.exitPromise
  await Promise.resolve()
}

describe('a retired Windows relay job', () => {
  // On macOS and Linux an agent's own exit reaps nothing; ending the job would kill a browser it opened.
  it('is released, not ended, when the agent exited on its own', async () => {
    await retired(false)
    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })

  it('ends what the agent left when Orca stopped it', async () => {
    await retired(true)
    expect([calls.released, calls.terminated]).toEqual([0, 1])
  })
})

describe('a Windows agent that exited while no app was attached', () => {
  // Its leftovers must outlive the daemon: a later stop (or crash) never ends a released job.
  it('keeps what it launched when the daemon then stops', async () => {
    const { jobs, managed } = adopted(false)
    await managed.exitPromise
    await jobs.dispose(Promise.resolve(), 100)
    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })

  it('keeps it when the daemon stops before the exit is settled', async () => {
    const { jobs } = adopted(false)
    await jobs.dispose(Promise.resolve(), 100)
    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })
})
