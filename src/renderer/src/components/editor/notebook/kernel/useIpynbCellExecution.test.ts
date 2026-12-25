// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { startRun } from './ipynb-kernel-runs'
import { getSession, updateSession } from './ipynb-kernel-store'
import { useIpynbCellExecution } from './useIpynbCellExecution'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('./ipynb-kernel-session', () => ({ runCells: vi.fn(), trustNotebook: vi.fn() }))

it('drops a finished run whose cell was converted to markdown mid-run, keeping code cell results', () => {
  const filePath = '/project/converted.ipynb'
  const content = `${JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      { cell_type: 'markdown', id: 'converted', metadata: {}, source: ['Explanation'] },
      {
        cell_type: 'code',
        id: 'still-code',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: []
      }
    ]
  })}\n`
  const finished = (text: string, executionCount: number) => {
    const run = startRun()
    return {
      ...run,
      outputs: [{ output_type: 'stream', name: 'stdout', text }],
      executionCount,
      finishedAt: run.startedAt
    }
  }
  updateSession(filePath, () => ({
    runs: { converted: finished('42\n', 1), 'still-code': finished('7\n', 2) }
  }))
  const applyContent = vi.fn()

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

  expect(applyContent).toHaveBeenCalledTimes(1)
  const [markdown, code] = JSON.parse(applyContent.mock.calls[0][0]).cells
  expect(markdown).toEqual({
    cell_type: 'markdown',
    id: 'converted',
    metadata: {},
    source: ['Explanation']
  })
  expect(code).toMatchObject({
    execution_count: 2,
    outputs: [{ output_type: 'stream', name: 'stdout', text: ['7\n'] }]
  })
  expect(getSession(filePath).runs.converted?.committed).toBe(true)
})

it('keeps the completed output when two panes observe the same finished run', () => {
  const filePath = '/project/split.ipynb'
  const initial = JSON.stringify({
    cells: [{ cell_type: 'code', id: 'a', source: [], outputs: [], execution_count: null }]
  })
  const run = startRun()
  run.outputs = [{ output_type: 'stream', name: 'stdout', text: '42\n' }]
  run.executionCount = 1
  run.finishedAt = run.startedAt
  updateSession(filePath, () => ({ runs: { a: run } }))
  let document = initial
  const pane = {
    fileId: filePath,
    filePath,
    worktreeId: 'worktree',
    rootPath: null,
    flushSourceDrafts: () => initial,
    applyContent: (content: string) => {
      document = content
    }
  }
  renderHook(() => {
    useIpynbCellExecution(pane)
    useIpynbCellExecution(pane)
  })
  expect(JSON.parse(document).cells[0]).toMatchObject({
    execution_count: 1,
    outputs: [{ output_type: 'stream', name: 'stdout', text: ['42\n'] }]
  })
})
