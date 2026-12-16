// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useIpynbCellExecution } from './useIpynbCellExecution'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type {
  KernelFrameEvent,
  KernelStartResult
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import {
  createVirtualEnvironment,
  interruptKernel,
  offerVirtualEnvironment,
  runCells,
  selectEnvironment,
  trustNotebook
} from './ipynb-kernel-session'
import { getSession, setEnvironment } from './ipynb-kernel-store'

const { startKernel, execute, createVenv, frameHandlers } = vi.hoisted(() => {
  const frameHandlers: ((event: KernelFrameEvent) => void)[] = []
  const api = {
    startKernel: vi.fn(),
    execute: vi.fn(),
    interrupt: vi.fn(),
    createVenv: vi.fn(),
    onKernelFrame: (handler: (event: KernelFrameEvent) => void) => {
      frameHandlers.push(handler)
      return () => {}
    }
  }
  Object.assign(window, { api: { notebook: api } })
  return { ...api, frameHandlers }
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

it('shows the kernel start reason without Electron’s IPC wrapper', async () => {
  const filePath = '/project/deleted.ipynb'
  startKernel.mockRejectedValue(
    new Error(
      "Error invoking remote method 'notebook:startKernel': Error: no such file or directory"
    )
  )
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })

  await runCells(filePath, [], null)

  expect(toast.error).toHaveBeenCalledWith(expect.any(String), {
    description: 'no such file or directory'
  })
})

it('shows the venv creation reason without Electron’s IPC wrapper', async () => {
  const filePath = '/project/setup.ipynb'
  createVenv.mockRejectedValue(
    new Error("Error invoking remote method 'notebook:createVenv': Error: Path is not authorized")
  )
  offerVirtualEnvironment(filePath, { path: '/usr/bin/python3', name: 'system' })

  await createVirtualEnvironment(filePath, null)

  expect(getSession(filePath).setup?.error).toBe('Path is not authorized')
})

it('updates a committed display from another cell without retaining its payload or saving transient IDs', async () => {
  const filePath = '/project/displays.ipynb'
  let content = JSON.stringify({
    cells: ['a', 'b'].map((id) => ({
      id,
      cell_type: 'code',
      source: [],
      outputs: [],
      execution_count: null
    }))
  })
  startKernel.mockResolvedValue({ status: 'ready' })
  trustNotebook(filePath)
  setEnvironment(filePath, { path: '/envs/a/bin/python', name: 'a' })
  const send = (frame: KernelFrameEvent['frame']) =>
    act(() => {
      for (const handler of frameHandlers) {
        handler({ filePath, frame })
      }
    })
  const display = (text: string) => ({
    data: { 'text/plain': text },
    metadata: {},
    transient: { display_id: 'job' }
  })
  const view = renderHook(() =>
    useIpynbCellExecution({
      filePath,
      worktreeId: 'worktree',
      rootPath: null,
      flushSourceDrafts: () => content,
      applyContent: (next) => {
        content = next
      }
    })
  )
  await runCells(
    filePath,
    [
      { key: 'a', code: 'show()' },
      { key: 'b', code: 'update()' }
    ],
    null
  )
  send({ type: 'stream', content: { name: 'stdout', text: 'keep\n' } })
  send({ type: 'display_data', content: display('pending') })
  send({ type: 'done', status: 'ok', execution_count: 1 })
  expect(getSession(filePath).runs.a.outputs).toEqual([])
  send({ type: 'update_display_data', content: display('in progress') })
  expect(JSON.parse(content).cells[0].outputs[1].data['text/plain']).toBe('in progress')
  send({ type: 'update_display_data', content: display('complete') })
  const edited = content.replace('complete', 'manually edited')
  const result = content
  content = edited
  send({ type: 'update_display_data', content: display('stale') })
  expect(content).toBe(edited)
  send({ type: 'done', status: 'ok', execution_count: 2 })
  view.unmount()
  const [first, second] = JSON.parse(result).cells
  expect(first.outputs).toEqual([
    { output_type: 'stream', name: 'stdout', text: ['keep\n'] },
    { output_type: 'display_data', data: { 'text/plain': 'complete' }, metadata: {} }
  ])
  expect(first.execution_count).toBe(1)
  expect(second.outputs).toEqual([])
})
