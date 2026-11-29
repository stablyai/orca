import { describe, expect, it, vi } from 'vitest'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  listLocalProcessesForExitProofFromRuntimeController,
  listProcessesFromRuntimeController
} from './inventory-operations'
import {
  getLocalPtyProvider,
  getRegisteredRexPtyProvider,
  setRexPtyProvider
} from '../provider/registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

function daemonListing(ids: string[]): Pick<IPtyProvider, 'listProcesses'> {
  return { listProcesses: async () => ids.map((id) => ({ id, cwd: '', title: '' })) }
}

describe('local exit-proof inventory', () => {
  it('answers from the provider installed once startup finishes, not the in-process stand-in', async () => {
    let finishStartup!: () => void
    const startup = new Promise<void>((resolve) => (finishStartup = resolve))
    let serving: Pick<IPtyProvider, 'listProcesses'> = new LocalPtyProvider()

    const listing = listLocalProcessesForExitProofFromRuntimeController(
      { getLocalPtyProviderStartupPromise: () => startup },
      () => serving
    )
    serving = daemonListing(['pty-daemon'])
    finishStartup()

    await expect(listing).resolves.toEqual({
      processes: [{ id: 'pty-daemon', cwd: '', title: '' }],
      inProcessOwner: false
    })
  })

  it('marks the in-process provider so its silence is not taken for exit', async () => {
    const inProcess = new LocalPtyProvider()
    await expect(
      listLocalProcessesForExitProofFromRuntimeController(
        { getLocalPtyProviderStartupPromise: () => undefined },
        () => inProcess
      )
    ).resolves.toMatchObject({ inProcessOwner: true })
  })

  it('spends one startup budget across callers, then refuses at once until startup finishes', async () => {
    let finishStartup!: () => void
    const startup = new Promise<void>((resolve) => (finishStartup = resolve))
    const deps = { getLocalPtyProviderStartupPromise: () => startup }
    const daemon = daemonListing(['pty-daemon'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = listLocalProcessesForExitProofFromRuntimeController(deps, () => daemon, 1000)
      const firstSettled = expect(first).rejects.toThrow('still starting')
      await vi.advanceTimersByTimeAsync(1000)
      await firstSettled
      // A later caller (the next backlog row) must not start a second wait.
      await expect(
        listLocalProcessesForExitProofFromRuntimeController(deps, () => daemon, 1000)
      ).rejects.toThrow('still starting')
    } finally {
      vi.useRealTimers()
    }
    finishStartup()
    await expect(
      listLocalProcessesForExitProofFromRuntimeController(deps, () => daemon, 1000)
    ).resolves.toMatchObject({ inProcessOwner: false })
  })

  it('subscribes to a hung startup once, however many proofs ask after the budget is spent', async () => {
    const startup = new Promise<void>(() => {})
    const subscribe = vi.spyOn(startup, 'then')
    const deps = { getLocalPtyProviderStartupPromise: () => startup }
    const daemon = daemonListing([])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = listLocalProcessesForExitProofFromRuntimeController(deps, () => daemon, 1000)
      const firstSettled = expect(first).rejects.toThrow('still starting')
      await vi.advanceTimersByTimeAsync(1000)
      await firstSettled
    } finally {
      vi.useRealTimers()
    }
    // Each later caller reads the cached verdict; none may add a reaction the hung promise keeps forever.
    for (let call = 0; call < 1000; call++) {
      await expect(
        listLocalProcessesForExitProofFromRuntimeController(deps, () => daemon, 1000)
      ).rejects.toThrow('still starting')
    }
    expect(subscribe).toHaveBeenCalledTimes(1)
  })
})

describe('backend-scoped recovery inventory', () => {
  it('queries only registered Rex and refuses when that owner is unavailable', async () => {
    const previous = getRegisteredRexPtyProvider()
    const standardList = vi.spyOn(getLocalPtyProvider(), 'listProcesses')
    const rex = new LocalPtyProvider()
    const list = vi
      .spyOn(rex, 'listProcesses')
      .mockResolvedValue([{ id: 'rex-fixture', cwd: '', title: '' }])
    try {
      setRexPtyProvider(rex)
      const opts = { localBackend: 'rex' as const, deadlineMs: 1234 }
      await expect(
        listProcessesFromRuntimeController({}, LOCAL_EXECUTION_HOST_ID, opts)
      ).resolves.toEqual([{ id: 'rex-fixture', cwd: '', title: '' }])
      expect(list).toHaveBeenCalledWith({ deadlineMs: 1234 })
      expect(standardList).not.toHaveBeenCalled()
      standardList.mockResolvedValue([{ id: 'standard-fixture', cwd: '', title: '' }])
      await expect(
        listProcessesFromRuntimeController({}, LOCAL_EXECUTION_HOST_ID, { localBackend: 'default' })
      ).resolves.toEqual([{ id: 'standard-fixture', cwd: '', title: '' }])
      expect(list).toHaveBeenCalledOnce()
      expect(standardList).toHaveBeenCalledOnce()
      standardList.mockClear()
      setRexPtyProvider(undefined)
      await expect(
        listProcessesFromRuntimeController({}, LOCAL_EXECUTION_HOST_ID, opts)
      ).rejects.toThrow('backend unavailable')
      expect(standardList).not.toHaveBeenCalled()
    } finally {
      setRexPtyProvider(previous)
      standardList.mockRestore()
      list.mockRestore()
    }
  })
})
