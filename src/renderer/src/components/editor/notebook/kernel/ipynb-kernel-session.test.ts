// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type {
  KernelFrameEvent,
  KernelStartResult
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { interruptKernel, runCells, selectEnvironment, trustNotebook } from './ipynb-kernel-session'
import { getSession, setEnvironment } from './ipynb-kernel-store'

const { startKernel, execute, emitFrame } = vi.hoisted(() => {
  let receiveFrame: ((event: KernelFrameEvent) => void) | undefined
  const api = {
    startKernel: vi.fn(),
    execute: vi.fn(),
    interrupt: vi.fn(),
    onKernelFrame: (handler: (event: KernelFrameEvent) => void) => {
      receiveFrame = handler
      return () => {}
    }
  }
  Object.assign(window, { api: { notebook: api } })
  return { ...api, emitFrame: (event: KernelFrameEvent) => receiveFrame?.(event) }
})

vi.mock('@/store/index', () => ({ useAppStore: { subscribe: () => () => {} } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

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

it('does not carry an interrupted run timeout into a later run of the same cell', async () => {
  vi.useFakeTimers()
  try {
    const filePath = '/project/rerun.ipynb'
    const cell = { key: 'cell', code: 'time.sleep(30)' }
    startKernel.mockResolvedValue({ status: 'ready' })
    trustNotebook(filePath)
    setEnvironment(filePath, { path: '/env/bin/python', name: 'env' })
    await runCells(filePath, [cell], null)
    interruptKernel(filePath)
    vi.advanceTimersByTime(1_000)
    emitFrame({ filePath, frame: { type: 'done', status: 'error', execution_count: 1 } })
    await runCells(filePath, [cell], null)

    vi.advanceTimersByTime(9_000)
    expect(getSession(filePath).interruptStalled).toBe(false)

    interruptKernel(filePath)
    vi.advanceTimersByTime(10_000)
    expect(getSession(filePath).interruptStalled).toBe(true)
    emitFrame({ filePath, frame: { type: 'done', status: 'error', execution_count: 2 } })
  } finally {
    vi.useRealTimers()
  }
})
