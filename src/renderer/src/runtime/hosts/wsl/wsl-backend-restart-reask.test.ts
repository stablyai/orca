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
const WSL_C = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\c'
const NATIVE = 'C:\\Users\\qa\\proj'
const IPC_UNAVAILABLE = (channel: string) =>
  new Error(`Error invoking remote method '${channel}': Error: backend_unavailable: disconnected.`)

const running = new Set<(distro: string) => void>()
const ready = new Set<(incarnation: string) => void>()
const emitRunning = (distro: string) => running.forEach((l) => l(distro))
const emitReady = (incarnation: string) => ready.forEach((l) => l(incarnation))
const preflightCheck = vi.fn()
const preflightDetectAgents = vi.fn()
const noop = () => {}
const flush = async () => (await Promise.resolve(), await Promise.resolve())
const track = (r: ReturnType<typeof createWslReadRefusals>, id: string, p: string, err?: Error) =>
  r.track(id, p, () => (err ? Promise.reject(err) : Promise.resolve())).catch(noop)

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}

beforeEach(() => {
  preflightCheck.mockReset()
  preflightDetectAgents.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (l: (d: string) => void) => (running.add(l), () => running.delete(l)),
      check: preflightCheck,
      detectAgents: preflightDetectAgents
    },
    agentStatus: {
      onBackendReady: (l: (i: string) => void) => (ready.add(l), () => ready.delete(l))
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  running.clear()
  ready.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('re-reads only refused panels on restart, survives backend_unavailable, replays once mid-read, and preserves normal signals', async () => {
  const refusals = createWslReadRefusals()
  const inFlight: ReturnType<typeof deferred<void>>[] = []
  const rereadA = vi.fn(() => {
    const next = deferred<void>()
    inFlight.push(next)
    void refusals.track('a', WSL_A, () => next.promise).catch(noop)
  })
  const [rereadB, rereadC, rereadN] = [vi.fn(), vi.fn(), vi.fn()]
  const hookA = renderHook(() => useWslRefusalRecovery(refusals, 'a', rereadA))
  renderHook(() => useWslRefusalRecovery(refusals, 'b', rereadB))
  renderHook(() => useWslRefusalRecovery(refusals, 'c', rereadC))
  renderHook(() => useWslRefusalRecovery(refusals, 'n', rereadN))

  await track(refusals, 'a', WSL_A, new Error(STOPPED))
  await track(refusals, 'b', WSL_B)
  await track(refusals, 'c', WSL_C, new Error(wslDistroStoppedMessage('Ubuntu')))
  await track(refusals, 'n', NATIVE)

  emitRunning(' UBUNTU ')
  expect([rereadA, rereadB, rereadC].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 1])

  await track(refusals, 'a', WSL_A, IPC_UNAVAILABLE('git:status'))
  emitReady('inc-2')
  expect([rereadA, rereadB, rereadN].map((fn) => fn.mock.calls.length)).toEqual([1, 0, 0])

  const overlap = deferred<void>()
  void refusals.track('a', WSL_A, () => overlap.promise).catch(noop)
  emitReady('inc-3')
  inFlight[0].reject(IPC_UNAVAILABLE('git:status'))
  await flush()
  expect(rereadA).toHaveBeenCalledTimes(1)
  overlap.reject(IPC_UNAVAILABLE('git:status'))
  await flush()
  expect(rereadA).toHaveBeenCalledTimes(2)
  inFlight[1].reject(new Error(STOPPED))
  await flush()
  expect(rereadA).toHaveBeenCalledTimes(2)

  hookA.unmount()
  emitReady('inc-4')
  expect(rereadA).toHaveBeenCalledTimes(2)
})

it('watchRefusedWslRead re-asks refused watches on restart, survives backend_unavailable, replays once mid-read, and handles normal signals', async () => {
  type Result = { refusedWslDistro?: string; value?: string }
  const calls: ReturnType<typeof deferred<Result>>[] = []
  const errors: unknown[] = []
  const answered = vi.fn(() => Promise.resolve<Result>({ value: 'ok' }))
  const stopRefused = watchRefusedWslRead({
    hostId: 'local',
    read: () => {
      const next = deferred<Result>()
      calls.push(next)
      return next.promise
    },
    refusedDistro: (r) => r.refusedWslDistro,
    onResult: noop,
    onError: (e) => errors.push(e)
  })
  const stopAnswered = watchRefusedWslRead({
    hostId: 'local',
    read: answered,
    refusedDistro: (r) => r.refusedWslDistro,
    onResult: noop,
    onError: noop
  })

  calls[0].resolve({ refusedWslDistro: 'orca-qa-f4' })
  await flush()
  emitRunning('Ubuntu')
  expect(calls).toHaveLength(1)

  emitReady('inc-2')
  expect(calls).toHaveLength(2)
  expect(answered).toHaveBeenCalledTimes(1)

  emitReady('inc-3')
  calls[1].reject(IPC_UNAVAILABLE('hooks:readIssueCommand'))
  await flush()
  expect(errors).toEqual([])
  expect(calls).toHaveLength(3)
  calls[2].resolve({ refusedWslDistro: 'orca-qa-f4' })
  await flush()
  expect(calls).toHaveLength(3)

  emitRunning('ORCA-QA-F4')
  expect(calls).toHaveLength(4)
  stopRefused()
  stopAnswered()
  expect([running.size, ready.size]).toEqual([0, 0])
})

it('re-asks refused explorer roots and preflight on restart without wakeWslDistro', async () => {
  const mount = (rootError: string | null, root: string) => {
    const resetAndLoad = vi.fn()
    const base = {
      workspaceKey: `ws:${root}`,
      visibleFilesWorktreePath: root,
      expanded: new Set<string>(),
      dirCache: {},
      loadingDirPaths: new Set<string>(),
      rootError,
      isDirStale: () => false,
      loadDir: () => Promise.resolve(true),
      refreshTree: () => Promise.resolve(),
      resetAndLoad,
      resetSelection: noop,
      clearNameFilter: noop
    }
    renderHook(() => useFileExplorerTreeLoadEffects(base))
    resetAndLoad.mockClear()
    return resetAndLoad
  }

  const refused = mount(STOPPED, WSL_A)
  const listed = mount(null, WSL_B)
  const localErr = mount('EACCES: permission denied', NATIVE)
  preflightCheck.mockResolvedValue({ bitbucket: { configured: false, authenticated: false } })
  preflightDetectAgents.mockRejectedValueOnce(new Error(STOPPED)).mockResolvedValue(['claude'])
  useAppStore.setState({ preflightStatusError: STOPPED })
  await useAppStore.getState().ensureDetectedAgents()

  const unsubs: (() => void)[] = []
  registerPreflightWslRetryIpcBridge(unsubs)
  emitReady('inc-2')
  await flush()

  expect(refused).toHaveBeenCalledWith()
  expect([listed, localErr].map((fn) => fn.mock.calls.length)).toEqual([0, 0])
  expect(preflightCheck).toHaveBeenCalledWith(undefined)
  expect(preflightDetectAgents).toHaveBeenCalledTimes(2)
  expect(preflightDetectAgents.mock.calls[1]?.[0]).not.toHaveProperty('wakeWslDistro')
  unsubs.forEach((unsub) => unsub())
})
