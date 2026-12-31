// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { startRun } from '@/lib/editor/notebook/ipynb-kernel-runs'
import { updateSession } from '@/lib/editor/notebook/ipynb-kernel-store'
import type { NotebookExecutionHost } from './ipynb-execution-host'
import { useIpynbCellExecution } from './useIpynbCellExecution'

vi.hoisted(() => {
  Object.assign(window, { api: { notebook: { onKernelFrame: () => () => {} } } })
})

const PATH = '/home/dev/project/analysis.ipynb'
const CONTENT = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [{ id: 'a', cell_type: 'code', metadata: {}, execution_count: null, outputs: [] }]
})

it('never writes local kernel output into a same-path notebook on another host', () => {
  updateSession(PATH, () => ({
    runs: {
      a: {
        ...startRun('print(1)'),
        outputs: [{ output_type: 'stream', name: 'stdout', text: '1\n' }],
        finishedAt: 1
      }
    }
  }))
  const open = (executionHost: NotebookExecutionHost) => {
    const applyContent = vi.fn()
    renderHook(() =>
      useIpynbCellExecution({
        fileId: executionHost,
        filePath: PATH,
        worktreeId: executionHost,
        executionHost,
        rootPath: null,
        flushSourceDrafts: () => CONTENT,
        applyContent
      })
    )
    return applyContent
  }

  expect(open('remote')).not.toHaveBeenCalled()
  // The run is still waiting for its own notebook.
  expect(open('local')).toHaveBeenCalledWith(expect.stringContaining('"stdout"'))
})
