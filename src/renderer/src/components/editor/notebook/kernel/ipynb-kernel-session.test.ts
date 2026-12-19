// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import {
  beginEditorPathMove,
  settleEditorPathMove
} from '@/components/editor/file-ownership/editor-path-move-inflight'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { handOffRenamedNotebookKernels } from './ipynb-kernel-rename'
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
import { getSession, notebookBinding, setEnvironment } from './ipynb-kernel-store'

const {
  startKernel,
  execute,
  createVenv,
  shutdownKernel,
  frameHandlers,
  storeListeners,
  getState
} = vi.hoisted(() => {
  const storeListeners: ((state: AppState, previous: AppState) => void)[] = []
  const frameHandlers: ((event: KernelFrameEvent) => void)[] = []
  const api = {
    startKernel: vi.fn(),
    execute: vi.fn(),
    interrupt: vi.fn(),
    shutdownKernel: vi.fn(),
    createVenv: vi.fn(),
    onKernelFrame: (handler: (event: KernelFrameEvent) => void) => {
      frameHandlers.push(handler)
      return () => {}
    }
  }
  Object.assign(window, { api: { notebook: api } })
  return { ...api, frameHandlers, storeListeners, getState: vi.fn<() => AppState>() }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState,
    subscribe: (listener: (state: AppState, previous: AppState) => void) => {
      storeListeners.push(listener)
      return () => {}
    }
  }
}))
vi.mock('./ipynb-execution-host', () => ({ resolveNotebookExecutionHost: () => 'local' }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(() => {
  vi.useRealTimers()
  getState.mockReset()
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
  expect(execute).toHaveBeenCalledWith({
    kernelId: notebookBinding(filePath)!.kernelId,
    code: 'value = 1'
  })
})

it('does not let an earlier interrupt deadline mark a rerun of the same cell as stalled', async () => {
  vi.useFakeTimers()
  const filePath = '/project/interrupt.ipynb'
  const cell = { key: 'cell', code: 'import time; time.sleep(60)' }
  const finish = (): void =>
    frameHandlers.forEach((handler) =>
      handler({
        kernelId: notebookBinding(filePath)!.kernelId,
        frame: { type: 'done', status: 'error', execution_count: 1 }
      })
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

const tab = (path: string): OpenFile => ({
  id: path,
  filePath: path,
  relativePath: path.slice('/project/'.length),
  worktreeId: 'project',
  mode: 'edit',
  language: 'notebook',
  isDirty: false
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The lifecycle only reads openFiles; this test fixes ownership to a local workspace.
const snapshot = (...paths: string[]): AppState => ({ openFiles: paths.map(tab) }) as AppState

function renameOpenNotebook(beforePath: string, afterPath: string): void {
  const before = snapshot(beforePath)
  const renamed = snapshot(afterPath)
  handOffRenamedNotebookKernels(before, [
    {
      oldFileId: beforePath,
      oldFilePath: beforePath,
      newFileId: afterPath,
      newFilePath: afterPath,
      newRelativePath: afterPath.slice('/project/'.length),
      newLanguage: 'notebook'
    }
  ])
  getState.mockReturnValue(renamed)
  for (const listener of storeListeners) {
    listener(renamed, before)
  }
}

it('keeps queued cells and live output with a renamed notebook when the old name is reused', async () => {
  const beforePath = '/project/rename-running.ipynb'
  const afterPath = '/project/results.ipynb'
  startKernel.mockResolvedValue({ status: 'ready' })
  trustNotebook(beforePath)
  setEnvironment(beforePath, { path: '/envs/analysis/bin/python', name: 'analysis' })
  await runCells(
    beforePath,
    [
      { key: 'first', code: 'value = 42' },
      { key: 'second', code: 'print(value)' }
    ],
    null
  )
  const original = notebookBinding(beforePath)!
  renameOpenNotebook(beforePath, afterPath)

  expect(getSession(beforePath).trusted).toBe(false)
  trustNotebook(beforePath)
  const replacement = notebookBinding(beforePath)!
  expect(replacement.kernelId).not.toBe(original.kernelId)

  const emit = (frame: KernelFrameEvent['frame']): void => {
    for (const handler of frameHandlers) {
      handler({ kernelId: original.kernelId, frame })
    }
  }
  emit({ type: 'done', status: 'ok', execution_count: 1 })
  const queuedExecution = execute.mock.lastCall?.[0]
  expect(queuedExecution).toEqual({ kernelId: original.kernelId, code: 'print(value)' })
  emit({ type: 'stream', content: { name: 'stdout', text: '42\n' } })
  emit({ type: 'done', status: 'ok', execution_count: 2 })
  expect(getSession(afterPath).runs.second).toMatchObject({
    executionCount: 2,
    outputs: [{ output_type: 'stream', name: 'stdout', text: '42\n' }]
  })
  expect(getSession(beforePath).runs).toEqual({})
  expect(shutdownKernel).not.toHaveBeenCalledWith({ kernelId: original.kernelId })

  for (const listener of storeListeners) {
    listener(snapshot(beforePath), snapshot(afterPath, beforePath))
  }
  expect(shutdownKernel).toHaveBeenCalledWith({ kernelId: original.kernelId })
  expect(notebookBinding(beforePath)).toBe(replacement)
})

it.each(['cancelled', 'failed', 'missing-notebook'] as const)(
  'only retries a missing path after rename during startup (%s)',
  async (status) => {
    const beforePath = `/project/${status}.ipynb`
    const afterPath = `/project/${status}-renamed.ipynb`
    let finishStart: (result: KernelStartResult) => void = () => {}
    startKernel.mockReset()
    startKernel
      .mockImplementationOnce(
        () =>
          new Promise<KernelStartResult>((resolve) => {
            finishStart = resolve
          })
      )
      .mockResolvedValueOnce({ status: 'ready' })
    trustNotebook(beforePath)
    setEnvironment(beforePath, { path: '/envs/analysis/bin/python', name: 'analysis' })
    const starting = runCells(beforePath, [{ key: 'cell', code: 'print(42)' }], null)
    renameOpenNotebook(beforePath, afterPath)

    finishStart(
      status === 'missing-notebook'
        ? { status, filePath: beforePath, detail: 'File was moved' }
        : status === 'failed'
          ? { status, detail: 'Python could not start' }
          : { status }
    )
    await starting

    if (status === 'missing-notebook') {
      expect(getSession(afterPath).status).toBe('ready')
      expect(getSession(afterPath).runs.cell.finishedAt).toBeNull()
      expect(startKernel).toHaveBeenCalledTimes(2)
      expect(startKernel).toHaveBeenLastCalledWith({
        filePath: afterPath,
        kernelId: notebookBinding(afterPath)!.kernelId,
        python: '/envs/analysis/bin/python'
      })
    } else {
      expect(getSession(afterPath).status).toBe('off')
      expect(getSession(afterPath).queue).toEqual([])
      expect(startKernel).toHaveBeenCalledTimes(1)
    }
  }
)

it.each(['accepted', 'rejected', 'closed'] as const)(
  'waits for the editor move before deciding whether to retry a missing notebook (%s)',
  async (outcome) => {
    const beforePath = `/project/move-${outcome}.ipynb`
    const afterPath = `/project/moved-${outcome}.ipynb`
    const before = snapshot(beforePath)
    const { promise: reply, resolve: finishStart } = Promise.withResolvers<KernelStartResult>()
    startKernel.mockReset()
    startKernel.mockReturnValueOnce(reply).mockResolvedValueOnce({ status: 'ready' })
    getState.mockReturnValue(before)
    trustNotebook(beforePath)
    setEnvironment(beforePath, { path: '/envs/analysis/bin/python', name: 'analysis' })
    const starting = runCells(beforePath, [{ key: 'cell', code: 'print(42)' }], null)

    beginEditorPathMove({
      operationId: beforePath,
      worktreeId: 'project',
      runtimeEnvironmentId: null,
      sourcePaths: [beforePath]
    })
    try {
      finishStart({ status: 'missing-notebook', filePath: beforePath, detail: 'File was moved' })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(getSession(beforePath).status).toBe('starting')
      expect(getSession(beforePath).queue.map(({ key }) => key)).toEqual(['cell'])

      if (outcome === 'accepted') {
        renameOpenNotebook(beforePath, afterPath)
      } else if (outcome === 'closed') {
        const closed = snapshot()
        getState.mockReturnValue(closed)
        for (const listener of storeListeners) {
          listener(closed, before)
        }
      }
    } finally {
      settleEditorPathMove(beforePath)
    }

    await starting
    if (outcome === 'accepted') {
      expect(getSession(afterPath).status).toBe('ready')
      expect(getSession(afterPath).runs.cell.finishedAt).toBeNull()
      expect(startKernel).toHaveBeenCalledTimes(2)
      expect(startKernel).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: afterPath }))
    } else {
      expect(getSession(beforePath).status).toBe('off')
      expect(getSession(beforePath).queue).toEqual([])
      expect(startKernel).toHaveBeenCalledTimes(1)
    }
  }
)
