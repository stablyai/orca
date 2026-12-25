// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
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
  restartKernel,
  runCells,
  selectEnvironment,
  trustNotebook
} from './ipynb-kernel-session'
import { EMPTY_EDITOR_BUFFER_VIEW_INDEX } from '@/store/slices/editor/buffers/editor-buffer-views'
import { flushClosingEditorBuffers } from '@/store/slices/editor/buffers/editor-pending-flush'
import { parseIpynbWithRawCells } from '../document/ipynb-parse'
import {
  applyNotebookOutput,
  markRunCommitted,
  patchStoredDisplays,
  withPendingDisplays
} from './ipynb-display-updates'
import { startRun } from './ipynb-kernel-runs'
import { getSession, setEnvironment, updateSession } from './ipynb-kernel-store'
import { useIpynbCellExecution } from './useIpynbCellExecution'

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

it('writes display updates from later cells into the cell that owns the display', async () => {
  const filePath = '/project/displays.ipynb'
  const codeCell = (id: string) => ({
    id,
    cell_type: 'code',
    source: [],
    outputs: [],
    execution_count: null
  })
  let content = JSON.stringify({
    // The viewer skips unknown cell types, so visible and raw indices differ.
    cells: [{ cell_type: 'heading', source: [] }, ...['a', 'b', 'c', 'd'].map(codeCell)]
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
  const storedOutputs = () =>
    JSON.parse(content).cells.map((cell: { outputs?: unknown }) => cell.outputs)
  const applyContent = vi.fn((next: string) => {
    content = next
  })
  renderHook(() =>
    useIpynbCellExecution({
      fileId: filePath,
      filePath,
      worktreeId: 'worktree',
      rootPath: null,
      flushSourceDrafts: () => content,
      applyContent
    })
  )
  await act(() =>
    runCells(
      filePath,
      ['a', 'b', 'c'].map((key) => ({ key, code: '' })),
      null
    )
  )
  send({ type: 'stream', content: { name: 'stdout', text: 'keep\n' } })
  send({ type: 'display_data', content: display('pending') })
  send({ type: 'done', status: 'ok', execution_count: 1 })
  expect(getSession(filePath).runs.a.outputs).toEqual([])

  applyContent.mockClear()
  send({ type: 'update_display_data', content: display('in progress') })
  send({ type: 'update_display_data', content: display('complete') })
  expect(applyContent).not.toHaveBeenCalled()
  send({ type: 'done', status: 'ok', execution_count: 2 })
  // Cell c still runs: b finishing writes the waiting update along with its own outputs.
  const stream = { output_type: 'stream', name: 'stdout', text: ['keep\n'] }
  const shown = (text: string) => ({
    output_type: 'display_data',
    data: { 'text/plain': text },
    metadata: {}
  })
  expect(storedOutputs()).toEqual([undefined, [stream, shown('complete')], [], [], []])

  send({ type: 'update_display_data', content: display('before close') })
  act(() => flushClosingEditorBuffers(EMPTY_EDITOR_BUFFER_VIEW_INDEX, [filePath]))
  expect(storedOutputs()[1]).toEqual([stream, shown('before close')])
  send({ type: 'done', status: 'ok', execution_count: 3 })

  // Restarting before the kernel goes idle keeps the update; its display id ends with the old kernel.
  await act(() => runCells(filePath, [{ key: 'c', code: '' }], null))
  send({ type: 'update_display_data', content: display('before restart') })
  await act(async () => restartKernel(filePath))
  expect(storedOutputs()[1]).toEqual([stream, shown('before restart')])
  await act(() => runCells(filePath, [{ key: 'd', code: '' }], null))
  send({ type: 'update_display_data', content: display('other kernel') })
  send({ type: 'done', status: 'ok', execution_count: 1 })
  expect(storedOutputs()[1]).toEqual([stream, shown('before restart')])
})

it('leaves a display alone once its stored output was edited', async () => {
  const filePath = '/project/edited.ipynb'
  const run = {
    ...startRun(),
    outputs: [
      {
        output_type: 'display_data',
        data: { 'text/plain': 'shown' },
        metadata: {},
        transient: { display_id: 'job' }
      }
    ],
    executionCount: 1,
    finishedAt: 1
  }
  updateSession(filePath, () => ({ runs: { a: run } }))
  markRunCommitted(filePath, 'a')
  const updated = applyNotebookOutput(getSession(filePath).runs, 'a', 'update_display_data', {
    data: { 'text/plain': 'stale' },
    transient: { display_id: 'job' }
  })
  const attempt = (text: string, executionCount = 1) => {
    const { notebook, rawCells } = parseIpynbWithRawCells(
      JSON.stringify({
        cells: [
          {
            cell_type: 'code',
            id: 'a',
            source: [],
            execution_count: executionCount,
            outputs: [{ output_type: 'display_data', data: { 'text/plain': text }, metadata: {} }]
          }
        ]
      })
    )
    const [output] = withPendingDisplays(notebook.cells[0], updated.a).outputs
    return {
      shown: output.kind === 'display' && output.items[0].value,
      stored: patchStoredDisplays(rawCells[0], notebook.cells[0], updated.a)?.[0].data
    }
  }
  expect(attempt('shown')).toEqual({ shown: 'stale', stored: { 'text/plain': 'stale' } })
  expect(attempt('manually edited')).toEqual({ shown: 'manually edited', stored: undefined })
  expect(attempt('shown', 2)).toEqual({ shown: 'shown', stored: undefined })

  // A refused write leaves the slot matching what Orca last stored, not the refused replacement.
  updateSession(filePath, () => ({ runs: updated }))
  markRunCommitted(filePath, 'a')
  const later = applyNotebookOutput(getSession(filePath).runs, 'a', 'update_display_data', {
    data: { 'text/plain': 'newer' },
    transient: { display_id: 'job' }
  })
  expect(later.a.displays?.slots[0].fingerprint).toBe(updated.a.displays?.slots[0].fingerprint)
})
