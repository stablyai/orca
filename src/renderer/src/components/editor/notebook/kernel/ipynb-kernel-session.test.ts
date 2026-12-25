// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type {
  KernelFrameEvent,
  KernelStartResult
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { interruptKernel, runCells, selectEnvironment, trustNotebook } from './ipynb-kernel-session'
import { getSession, setEnvironment } from './ipynb-kernel-store'

const { startKernel, execute, frameHandlers, disconnectHandlers } = vi.hoisted(() => {
  const frameHandlers: ((event: KernelFrameEvent) => void)[] = []
  const disconnectHandlers: (() => void)[] = []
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
  return { ...api, frameHandlers, disconnectHandlers }
})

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

it('marks a running cell dead when the desktop backend disconnects and never returns', async () => {
  const filePath = '/project/backend-death.ipynb'
  startKernel.mockResolvedValue({ status: 'ready' })
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })
  await runCells(filePath, [{ key: 'cell', code: 'import time; time.sleep(60)' }], null)
  expect(getSession(filePath).runs.cell.finishedAt).toBeNull()

  disconnectHandlers.forEach((handler) => handler())

  const session = getSession(filePath)
  expect(session.status).toBe('dead')
  expect(session.runs.cell.finishedAt).not.toBeNull()
  expect(session.runs.cell.outputs).toHaveLength(1)
})
