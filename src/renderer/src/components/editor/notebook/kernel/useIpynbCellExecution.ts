// @protected-copy
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { resolveNotebookExecutionHost, type NotebookExecutionHost } from './ipynb-execution-host'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  clearIpynbOutputs,
  updateIpynbCellRuns,
  withIpynbCellIds
} from '../document/ipynb-cell-mutations'
import { markRunCommitted, patchStoredDisplays } from '@/lib/editor/notebook/ipynb-display-updates'
import { toStoredOutputs, type NotebookOutput } from '@/lib/editor/notebook/ipynb-kernel-outputs'
import { forgetFinishedRuns } from '@/lib/editor/notebook/ipynb-kernel-runs'
import { runCells, trustNotebook } from './ipynb-kernel-session'
import {
  getSession,
  uncommittedRuns,
  useUncommittedRunKeys
} from '@/lib/editor/notebook/ipynb-kernel-store'
import {
  parseIpynb,
  parseIpynbWithRawCells,
  type ParsedIpynb
} from '@/lib/editor/notebook/ipynb-parse'
import { getIpynbCellKey } from '../document/ipynb-source-drafts'

function executionRefusal(host: NotebookExecutionHost, language: string): string | null {
  switch (host) {
    case 'remote':
      return translate(
        'auto.components.editor.IpynbViewer.localOnly',
        'Notebook cells can only run for files on this computer.'
      )
    case 'unresolved':
      return translate(
        'auto.components.editor.IpynbViewer.ownerUnresolved',
        "Orca can't tell which computer this notebook is on yet, so its cells can't run."
      )
    case 'local':
      return language === 'python'
        ? null
        : translate(
            'auto.components.editor.IpynbViewer.pythonOnly',
            'Only Python notebooks can run in Orca.'
          )
  }
}

type UseIpynbCellExecutionArgs = {
  fileId: string
  filePath: string
  worktreeId: string
  executionHost: NotebookExecutionHost
  /** The workspace root, where the search for a project `.venv` stops. */
  rootPath: string | null
  notebook?: ParsedIpynb | null
  flushSourceDrafts: () => string
  applyContent: (content: string) => void
}

type PendingRun = {
  filePath: string
  worktreeId: string
  indexes: number[]
  sourceText: string
}

export function useIpynbCellExecution({
  fileId,
  filePath,
  worktreeId,
  executionHost,
  rootPath,
  notebook: displayed,
  flushSourceDrafts,
  applyContent
}: UseIpynbCellExecutionArgs) {
  // Why: kernel sessions are keyed by local path, which a notebook on another host can share.
  const kernelPath = executionHost === 'local' ? filePath : null
  const uncommittedRunKeys = useUncommittedRunKeys(kernelPath)
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null)

  const commitFinishedRuns = useCallback((): void => {
    if (kernelPath === null) {
      return
    }
    // Another pane may have consumed the output, or a rerun may have replaced it since render.
    const pending = uncommittedRuns(getSession(kernelPath))
    if (pending.length === 0) {
      return
    }
    const latestContent = flushSourceDrafts()
    let nextContent = latestContent
    let updates: {
      key: string
      index: number
      outputs: NotebookOutput[]
      executionCount: number | null
    }[] = []
    try {
      const { notebook, rawCells } = parseIpynbWithRawCells(latestContent)
      const { cells } = notebook
      for (const [key, run] of pending) {
        const index = cells.findIndex((cell, cellIndex) => getIpynbCellKey(cell, cellIndex) === key)
        // Why: a cell converted to markdown/raw mid-run keeps its id but must not take code-only fields.
        if (cells[index]?.kind === 'code') {
          const outputs = run.displays
            ? patchStoredDisplays(rawCells[notebook.visibleIndices[index]], cells[index], run)
            : toStoredOutputs(run.outputs)
          if (outputs) {
            updates.push({ key, index, outputs, executionCount: run.executionCount })
          }
        }
      }
      nextContent = updateIpynbCellRuns(notebook, updates)
    } catch {
      // An unparseable document has no cells to take outputs; drop them.
      updates = []
    }
    for (const [key] of pending) {
      markRunCommitted(kernelPath, key, updates.find((update) => update.key === key)?.outputs)
    }
    if (nextContent !== latestContent) {
      applyContent(nextContent)
    }
  }, [applyContent, flushSourceDrafts, kernelPath])

  // Keep completed outputs in the kernel session until the notebook document mounts to consume them.
  useEffect(() => {
    if (uncommittedRunKeys.length > 0) {
      commitFinishedRuns()
    }
  }, [commitFinishedRuns, uncommittedRunKeys])

  // Save and close take waiting display updates; a kernel's update must not count as an unsaved edit.
  useEffect(
    () => registerPendingEditorFlush(fileId, commitFinishedRuns, () => false),
    [commitFinishedRuns, fileId]
  )

  const run = (indexes: number[], confirmedSource?: string): void => {
    const drafted = flushSourceDrafts()
    const confirmed = confirmedSource !== undefined
    if (confirmed && drafted !== confirmedSource) {
      return
    }
    const notebook = displayed?.sourceText === drafted ? displayed : parseIpynb(drafted)
    const codeIndexes = indexes.filter((index) => notebook.cells[index]?.kind === 'code')
    if (codeIndexes.length === 0) {
      return
    }
    const refusal = executionRefusal(
      resolveNotebookExecutionHost(useAppStore.getState(), worktreeId),
      notebook.language
    )
    if (refusal) {
      toast.error(refusal)
      return
    }
    if (!confirmed && !getSession(filePath).trusted) {
      setPendingRun({ filePath, worktreeId, indexes: codeIndexes, sourceText: drafted })
      return
    }
    // Why: id-less (nbformat 4.4) cells are keyed by index, so a move mid-run would misroute output.
    const content = withIpynbCellIds(notebook)
    if (content !== drafted) {
      applyContent(content)
    }
    const { cells } = content === drafted ? notebook : parseIpynb(content)
    const queued = codeIndexes.flatMap((index) => {
      const cell = cells[index]
      return cell ? [{ key: getIpynbCellKey(cell, index), code: cell.source }] : []
    })
    if (confirmed) {
      trustNotebook(filePath)
    }
    useAppStore.getState().makePreviewFilePermanent(fileId)
    void runCells(filePath, queued, rootPath)
  }

  const confirmPendingRun = (): void => {
    setPendingRun(null)
    if (pendingRun?.filePath === filePath && pendingRun.worktreeId === worktreeId) {
      run(pendingRun.indexes, pendingRun.sourceText)
    }
  }

  const clearAllOutputs = (): void => {
    const text = flushSourceDrafts()
    applyContent(clearIpynbOutputs(displayed?.sourceText === text ? displayed : text))
    forgetFinishedRuns(filePath)
  }

  return {
    kernelPath,
    pendingRun,
    cancelPendingRun: () => setPendingRun(null),
    confirmPendingRun,
    runCell: (index: number) => run([index]),
    runAll: (cellCount: number) => run([...Array(cellCount).keys()]),
    clearAllOutputs
  }
}
