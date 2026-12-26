// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type {
  KernelFrameEvent,
  KernelStartResult
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { BACKEND_CONNECTION_CHANGED } from '../../../../../../shared/backend/backend-service-constants'
import { interruptKernel, runCells, selectEnvironment, trustNotebook } from './ipynb-kernel-session'
import { getSession, setEnvironment } from '@/lib/editor/notebook/ipynb-kernel-store'

const { startKernel, execute, frameHandlers, disconnectHandlers, ipcListeners, peerPorts } =
  vi.hoisted(() => {
    const frameHandlers: ((event: KernelFrameEvent) => void)[] = []
    const disconnectHandlers: (() => void)[] = []
    const ipcListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const peerPorts: MessagePort[] = []
    const api = {
      startKernel: vi.fn(),
      execute: vi.fn(),
      interrupt: vi.fn(),
      createVenv: vi.fn(),
      onKernelFrame: (handler: (event: KernelFrameEvent) => void) => {
        frameHandlers.push(handler)
        return () => {}
      },
      onBackendDisconnected: (handler: () => void) => {
        disconnectHandlers.push(handler)
        return () => {}
      }
    }
    Object.assign(window, { api: { notebook: api } })
    return { ...api, frameHandlers, disconnectHandlers, ipcListeners, peerPorts }
  })

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: vi.fn(),
    send: vi.fn(),
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const set = ipcListeners.get(channel) ?? new Set()
      set.add(listener)
      ipcListeners.set(channel, set)
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      ipcListeners.get(channel)?.delete(listener)
    }
  }
}))
vi.mock('../../../../../../shared/backend/desktop-core-owner-switch', () => ({
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
}))
vi.mock('../../../../../../preload/backend/acquire-backend-port', () => ({
  acquireBackendPort: async () => {
    const { port1, port2 } = new MessageChannel()
    peerPorts.push(port1)
    port1.start()
    return { port: port2, incarnation: 'same-backend' }
  }
}))
vi.mock('@/store/index', () => ({ useAppStore: { subscribe: () => () => {} } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(() => {
  vi.useRealTimers()
})

it('ignores the reply of a kernel start superseded by a newer interpreter pick', async () => {
  const filePath = '/project/analysis.ipynb'
  const replies: ((result: KernelStartResult) => void)[] = []
  startKernel.mockImplementation(
    () =>
      new Promise<KernelStartResult>((resolve) => {
        replies.push(resolve)
      })
  )
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })

  const olderStart = runCells(filePath, [], null)
  await vi.waitFor(() => expect(startKernel).toHaveBeenCalledTimes(1))
  selectEnvironment(filePath, { path: '/envs/b/bin/python', name: 'b' })
  await vi.waitFor(() => expect(startKernel).toHaveBeenCalledTimes(2))
  await runCells(filePath, [{ key: 'cell', code: 'value = 1' }], null)
  const [olderReply, newerReply] = replies
  olderReply({ status: 'failed', detail: 'superseded' })
  await olderStart
  newerReply({ status: 'ready' })

  await vi.waitFor(() => expect(getSession(filePath).status).toBe('ready'))
  expect(execute).toHaveBeenCalledWith({ filePath, code: 'value = 1' })
})

it('does not let an earlier interrupt deadline mark a rerun of the same cell as stalled', async () => {
  vi.useFakeTimers()
  const filePath = '/project/interrupt.ipynb'
  const cell = { key: 'cell', code: 'import time; time.sleep(60)' }
  const finish = (): void =>
    frameHandlers.forEach((handler) =>
      handler({ filePath, frame: { type: 'done', status: 'error', execution_count: 1 } })
    )
  startKernel.mockResolvedValue({ status: 'ready' })
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })
  await runCells(filePath, [cell], null)

  interruptKernel(filePath)
  vi.advanceTimersByTime(1_000)
  finish()
  await runCells(filePath, [cell], null)
  vi.advanceTimersByTime(9_000)
  expect(getSession(filePath).interruptStalled).toBe(false)

  interruptKernel(filePath)
  vi.advanceTimersByTime(10_000)
  expect(getSession(filePath).interruptStalled).toBe(true)
})

it('does not run cells interrupted while the kernel was starting', async () => {
  const filePath = '/project/starting.ipynb'
  let reply: (result: KernelStartResult) => void = () => {}
  startKernel.mockImplementation(
    () =>
      new Promise<KernelStartResult>((resolve) => {
        reply = resolve
      })
  )
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })
  const started = runCells(filePath, [{ key: 'cell', code: 'delete_rows()' }], null)

  interruptKernel(filePath)
  reply({ status: 'ready' })
  await started

  expect(getSession(filePath).status).toBe('ready')
  expect(execute).not.toHaveBeenCalledWith({ filePath, code: 'delete_rows()' })
})

it('runs a cell with its latest code when it is run again while waiting or executing', async () => {
  const filePath = '/project/rerun.ipynb'
  const run = (...cells: [string, string][]): Promise<void> =>
    runCells(
      filePath,
      cells.map(([key, code]) => ({ key, code })),
      null
    )
  const finish = (): void =>
    frameHandlers.forEach((handler) =>
      handler({ filePath, frame: { type: 'done', status: 'ok', execution_count: 1 } })
    )
  startKernel.mockResolvedValue({ status: 'ready' })
  execute.mockClear()
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })

  await run(['load', 'load()'], ['rate', 'rate = 0.1'], ['report', 'report()'])
  await run(['load', 'load()'], ['rate', 'rate = 0.5'], ['report', 'report()'])
  finish()
  await run(['rate', 'rate = 0.7'])
  for (let done = 0; done < 5; done++) {
    finish()
  }

  expect(execute.mock.calls).toEqual(
    ['load()', 'rate = 0.5', 'rate = 0.7', 'report()'].map((code) => [{ filePath, code }])
  )
})

it('keeps a live notebook running when only the direct port closes, and stops it when the backend dies', async () => {
  const { notebookApi } =
    await import('../../../../../../preload/api/document-preview/notebook-bridge')
  const { backendUsageTransport } =
    await import('../../../../../../preload/usage/backend-port-client')
  const emitBackendConnection = (state: { connected: boolean; unavailable: boolean }): void => {
    ipcListeners.get(BACKEND_CONNECTION_CHANGED)?.forEach((listener) => listener({}, state))
  }
  let portConnected = false
  const offPort = backendUsageTransport.onConnectionChanged((connected) => {
    portConnected = connected
  })
  const offDisconnect = notebookApi.onBackendDisconnected?.(() =>
    disconnectHandlers.forEach((handler) => handler())
  )
  expect(offDisconnect).toBeTypeOf('function')

  try {
    emitBackendConnection({ connected: true, unavailable: false })
    void backendUsageTransport.invoke('claudeUsage:getScanState').catch(() => {})
    await vi.waitFor(() => expect(peerPorts.length).toBeGreaterThan(0))
    await vi.waitFor(() => expect(portConnected).toBe(true))

    const filePath = '/project/backend-death.ipynb'
    startKernel.mockResolvedValue({ status: 'ready' })
    trustNotebook(filePath)
    setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })
    await runCells(filePath, [{ key: 'cell', code: 'import time; time.sleep(60)' }], null)
    expect(getSession(filePath).runs.cell.finishedAt).toBeNull()

    // Drop only the window's direct port while the backend process stays alive.
    peerPorts.at(-1)?.close()
    await vi.waitFor(() => expect(portConnected).toBe(false))
    frameHandlers.forEach((handler) =>
      handler({
        filePath,
        frame: { type: 'stream', content: { name: 'stdout', text: 'still alive' } }
      })
    )
    expect(getSession(filePath).status).toBe('ready')
    expect(getSession(filePath).runs.cell.finishedAt).toBeNull()
    expect(getSession(filePath).runs.cell.outputs).toHaveLength(1)

    // Backend dies and restarts (even while the direct port is already closed): cell stops.
    emitBackendConnection({ connected: false, unavailable: false })
    const afterRestartDeath = getSession(filePath)
    expect(afterRestartDeath.status).toBe('dead')
    expect(afterRestartDeath.runs.cell.finishedAt).not.toBeNull()
    expect(afterRestartDeath.runs.cell.outputs).toHaveLength(2)

    // Backend dies for good: running cell stops too.
    const permanentPath = '/project/backend-death-permanent.ipynb'
    trustNotebook(permanentPath)
    setEnvironment(permanentPath, { path: '/envs/a/bin/python', name: 'a' })
    await runCells(permanentPath, [{ key: 'cell', code: 'import time; time.sleep(60)' }], null)
    emitBackendConnection({ connected: false, unavailable: true })
    const afterPermanentDeath = getSession(permanentPath)
    expect(afterPermanentDeath.status).toBe('dead')
    expect(afterPermanentDeath.runs.cell.finishedAt).not.toBeNull()
    expect(afterPermanentDeath.runs.cell.outputs).toHaveLength(1)
  } finally {
    offDisconnect?.()
    offPort()
  }
})
