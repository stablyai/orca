// @protected-copy
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { resolveNotebookExecutionHost, type NotebookExecutionHost } from './ipynb-execution-host'
import {
  clearIpynbOutputs,
  updateIpynbCellRuns,
  withIpynbCellIds
} from '../document/ipynb-cell-mutations'
import { markRunCommitted, patchStoredDisplays } from './ipynb-display-updates'
import { toStoredOutputs } from './ipynb-kernel-outputs'
import { forgetFinishedRuns } from './ipynb-kernel-runs'
import { runCells, trustNotebook } from './ipynb-kernel-session'
import {
  getCellRun,
  getSession,
  useUncommittedRunKeys,
  type QueuedCell
} from './ipynb-kernel-store'
import { parseIpynb, parseIpynbWithRawCells, type ParsedIpynb } from '../document/ipynb-parse'
import '../document/useIpynbDocumentEditing'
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
  filePath: string
  worktreeId: string
  /** The workspace root, where the search for a project `.venv` stops. */
  rootPath: string | null
  notebook?: ParsedIpynb | null
  flushSourceDrafts: () => string
  applyContent: (content: string) => void
}

export function useIpynbCellExecution({
  filePath,
  worktreeId,
  rootPath,
  notebook: displayed,
  flushSourceDrafts,
  applyContent
}: UseIpynbCellExecutionArgs) {
  const uncommittedRunKeys = useUncommittedRunKeys(filePath)
  const [pendingRun, setPendingRun] = useState<QueuedCell[] | null>(null)

  // Keep completed outputs in the kernel session until the notebook document mounts to consume them.
  useEffect(() => {
    // Another pane may have consumed the output, or a rerun may have replaced it since render.
    const pendingKeys = uncommittedRunKeys.filter((key) => {
      const run = getCellRun(filePath, key)
      return run && run.finishedAt !== null && !run.committed
    })
    if (pendingKeys.length === 0) {
      return
    }
    const latestContent = flushSourceDrafts()
    let nextContent = latestContent
    try {
      const { notebook, rawCells } = parseIpynbWithRawCells(latestContent)
      const { cells } = notebook
      const updates: {
        index: number
        outputs: Record<string, unknown>[]
        executionCount: number | null
      }[] = []
      for (const key of pendingKeys) {
        const run = getCellRun(filePath, key)
        const index = cells.findIndex((cell, cellIndex) => getIpynbCellKey(cell, cellIndex) === key)
        // Why: a cell converted to markdown/raw mid-run keeps its id but must not take code-only fields.
        if (run && cells[index]?.kind === 'code') {
          const outputs = run.displays
            ? patchStoredDisplays(rawCells[notebook.visibleIndices[index]], run, key)
            : toStoredOutputs(run.outputs)
          if (outputs) {
            updates.push({ index, outputs, executionCount: run.executionCount })
          }
        }
      }
      nextContent = updateIpynbCellRuns(notebook, updates)
    } catch {
      // An unparseable document has no cells to take outputs; drop them.
    }
    for (const key of pendingKeys) {
      markRunCommitted(filePath, key)
    }
    if (nextContent !== latestContent) {
      applyContent(nextContent)
    }
  }, [applyContent, filePath, flushSourceDrafts, uncommittedRunKeys])

  const run = (indexes: number[]): void => {
    const drafted = flushSourceDrafts()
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
    if (getSession(filePath).trusted) {
      void runCells(filePath, queued, rootPath)
    } else {
      setPendingRun(queued)
    }
  }

  const confirmPendingRun = (): void => {
    trustNotebook(filePath)
    setPendingRun(null)
    if (pendingRun) {
      void runCells(filePath, pendingRun, rootPath)
    }
  }

  const clearAllOutputs = (): void => {
    const text = flushSourceDrafts()
    applyContent(clearIpynbOutputs(displayed?.sourceText === text ? displayed : text))
    forgetFinishedRuns(filePath)
  }

  return {
    pendingRun,
    cancelPendingRun: () => setPendingRun(null),
    confirmPendingRun,
    runCell: (index: number) => run([index]),
    runAll: (cellCount: number) => run([...Array(cellCount).keys()]),
    clearAllOutputs
  }
}
