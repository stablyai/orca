// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useFileExplorerTreeLoadEffects } from '@/components/right-sidebar/file-explorer/tree/use-file-explorer-tree-load-effects'
import { useWslRefusalRecovery } from '@/components/right-sidebar/source-control/sync/use-refresh-on-host-contact'
import { createWslReadRefusals } from '@/components/right-sidebar/source-control/sync/wsl-status-refusals'
import { useAppStore } from '@/store/index'
import { registerPreflightWslRetryIpcBridge } from './preflight-wsl-retry-ipc-bridge'
import { watchRefusedWslRead } from './wsl-refused-read-watch'

const STOPPED = wslDistroStoppedMessage('orca-qa-f4')
const WSL_A = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\a'
const WSL_B = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\b'
const NATIVE = 'C:\\Users\\qa\\proj'

const runningListeners = new Set<(distro: string) => void>()
const readyListeners = new Set<(incarnation: string) => void>()
const emitBackendReady = (incarnation: string): void =>
  readyListeners.forEach((listener) => listener(incarnation))

const preflightCheck = vi.fn()
const preflightDetectAgents = vi.fn()

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  runningListeners.clear()
  readyListeners.clear()
  preflightCheck.mockReset()
  preflightDetectAgents.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        runningListeners.add(listener)
        return () => runningListeners.delete(listener)
      },
      check: preflightCheck,
      detectAgents: preflightDetectAgents
    },
    agentStatus: {
      onBackendReady: (listener: (incarnation: string) => void) => {
        readyListeners.add(listener)
        return () => readyListeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  runningListeners.clear()
  readyListeners.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('re-reads only refused panels on backend restart, survives backend_unavailable, replays one second restart without looping, and ignores unmounted panels', async () => {
  const refusals = createWslReadRefusals()
  const inFlight: ReturnType<typeof deferred<void>>[] = []
  const rereadA = vi.fn(() => {
    const next = deferred<void>()
    inFlight.push(next)
    void refusals.track('a', WSL_A, () => next.promise).catch(() => {})
  })
  const rereadB = vi.fn()
  const rereadN = vi.fn()

  const hookA = renderHook(() => useWslRefusalRecovery(refusals, 'a', rereadA))
  renderHook(() => useWslRefusalRecovery(refusals, 'b', rereadB))
  renderHook(() => useWslRefusalRecovery(refusals, 'n', rereadN))

  await refusals.track('a', WSL_A, () => Promise.reject(new Error(STOPPED))).catch(() => {})
  await refusals.track('b', WSL_B, () => Promise.resolve())
  await refusals.track('n', NATIVE, () => Promise.resolve())
  // A poll failing with IPC-wrapped backend_unavailable while the backend dies keeps the refusal.
  await refusals
    .track('a', WSL_A, () =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'git:status': Error: backend_unavailable: Orca disconnected."
        )
      )
    )
    .catch(() => {})

  emitBackendReady('inc-2')
  expect(rereadA).toHaveBeenCalledTimes(1)
  expect(rereadB).not.toHaveBeenCalled()
  expect(rereadN).not.toHaveBeenCalled()

  // A second restart during the re-read asks once more after backend_unavailable and does not loop.
  emitBackendReady('inc-3')
  expect(rereadA).toHaveBeenCalledTimes(1)
  inFlight[0].reject(
    Object.assign(new Error('backend_unavailable: restarted'), { code: 'backend_unavailable' })
  )
  await flushMicrotasks()
  expect(rereadA).toHaveBeenCalledTimes(2)

  inFlight[1].reject(new Error(STOPPED))
  await flushMicrotasks()
  expect(rereadA).toHaveBeenCalledTimes(2)

  // Unmounting stops any further re-read on later restarts.
  hookA.unmount()
  emitBackendReady('inc-4')
  expect(rereadA).toHaveBeenCalledTimes(2)
})

it('watchRefusedWslRead re-asks only refused watches on restart, survives backend_unavailable, replays one mid-read restart, and stops on cancel', async () => {
  type Result = { refusedWslDistro?: string; value?: string }
  const refusedCalls: ReturnType<typeof deferred<Result>>[] = []
  const refusedResults: Result[] = []
  const refusedErrors: unknown[] = []
  const answeredRead = vi.fn(() => Promise.resolve<Result>({ value: 'ok' }))

  const stopRefused = watchRefusedWslRead({
    hostId: 'local',
    read: () => {
      const next = deferred<Result>()
      refusedCalls.push(next)
      return next.promise
    },
    refusedDistro: (result) => result.refusedWslDistro,
    onResult: (result) => refusedResults.push(result),
    onError: (error) => refusedErrors.push(error)
  })
  const stopAnswered = watchRefusedWslRead({
    hostId: 'local',
    read: answeredRead,
    refusedDistro: (result) => result.refusedWslDistro,
    onResult: () => {},
    onError: () => {}
  })

  refusedCalls[0].resolve({ refusedWslDistro: 'orca-qa-f4' })
  await flushMicrotasks()
  expect(refusedCalls).toHaveLength(1)
  expect(answeredRead).toHaveBeenCalledTimes(1)

  emitBackendReady('inc-2')
  expect(refusedCalls).toHaveLength(2)
  expect(answeredRead).toHaveBeenCalledTimes(1)

  // A second restart during the re-read replays once when backend_unavailable lands, without onError or looping.
  emitBackendReady('inc-3')
  refusedCalls[1].reject(
    new Error(
      "Error invoking remote method 'hooks:readIssueCommand': Error: backend_unavailable: Orca disconnected."
    )
  )
  await flushMicrotasks()
  expect(refusedErrors).toEqual([])
  expect(refusedCalls).toHaveLength(3)

  refusedCalls[2].resolve({ refusedWslDistro: 'orca-qa-f4' })
  await flushMicrotasks()
  expect(refusedCalls).toHaveLength(3)
  expect(refusedResults).toEqual([
    { refusedWslDistro: 'orca-qa-f4' },
    { refusedWslDistro: 'orca-qa-f4' }
  ])

  // Unmounting mid-read prevents any further read or callback.
  emitBackendReady('inc-4')
  expect(refusedCalls).toHaveLength(4)
  stopRefused()
  emitBackendReady('inc-5')
  refusedCalls[3].resolve({ refusedWslDistro: 'orca-qa-f4' })
  await flushMicrotasks()
  expect(refusedCalls).toHaveLength(4)
  expect(refusedResults).toHaveLength(2)

  stopAnswered()
})

it('re-asks refused explorer roots and preflight on backend restart without wakeWslDistro', async () => {
  const mountExplorer = (rootError: string | null, root: string) => {
    const resetAndLoad = vi.fn()
    const hook = renderHook(() =>
      useFileExplorerTreeLoadEffects({
        workspaceKey: `ws:${root}`,
        visibleFilesWorktreePath: root,
        expanded: new Set(),
        dirCache: {},
        loadingDirPaths: new Set(),
        rootError,
        isDirStale: () => false,
        loadDir: vi.fn(() => Promise.resolve(true)),
        refreshTree: vi.fn(() => Promise.resolve()),
        resetAndLoad,
        resetSelection: vi.fn(),
        clearNameFilter: vi.fn()
      })
    )
    resetAndLoad.mockClear()
    return { resetAndLoad, hook }
  }

  const refused = mountExplorer(STOPPED, WSL_A)
  const listed = mountExplorer(null, WSL_B)
  const localErr = mountExplorer('EACCES: permission denied', NATIVE)

  preflightCheck.mockResolvedValue({ bitbucket: { configured: false, authenticated: false } })
  preflightDetectAgents.mockRejectedValueOnce(new Error(STOPPED)).mockResolvedValue(['claude'])
  useAppStore.setState({ preflightStatusError: STOPPED })
  await useAppStore.getState().ensureDetectedAgents()
  expect(preflightDetectAgents).toHaveBeenCalledTimes(1)

  const unsubs: (() => void)[] = []
  registerPreflightWslRetryIpcBridge(unsubs)

  emitBackendReady('inc-2')
  await flushMicrotasks()

  expect(refused.resetAndLoad).toHaveBeenCalledTimes(1)
  expect(refused.resetAndLoad).toHaveBeenCalledWith()
  expect(listed.resetAndLoad).not.toHaveBeenCalled()
  expect(localErr.resetAndLoad).not.toHaveBeenCalled()
  expect(preflightCheck).toHaveBeenCalledTimes(1)
  expect(preflightCheck.mock.calls[0]?.[0]).toBeUndefined()
  expect(preflightDetectAgents).toHaveBeenCalledTimes(2)
  expect(preflightDetectAgents.mock.calls[1]?.[0]).not.toHaveProperty('wakeWslDistro')

  refused.hook.unmount()
  listed.hook.unmount()
  localErr.hook.unmount()
  unsubs.forEach((unsub) => unsub())
  emitBackendReady('inc-3')
  await flushMicrotasks()
  expect(refused.resetAndLoad).toHaveBeenCalledTimes(1)
  expect(preflightCheck).toHaveBeenCalledTimes(1)
  expect(preflightDetectAgents).toHaveBeenCalledTimes(2)
})
