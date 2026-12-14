import { translate } from '@/i18n/i18n'
import type { KernelFrame } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { applyKernelOutput, type NotebookOutput } from './ipynb-kernel-outputs'
import {
  getSession,
  runningCellKey,
  updateSession,
  type CellRun,
  type NotebookKernelSession
} from './ipynb-kernel-store'

export function startRun(): CellRun {
  return {
    outputs: [],
    clearOnNextOutput: false,
    executionCount: null,
    startedAt: Date.now(),
    finishedAt: null,
    committed: false
  }
}

export function markRunCommitted(filePath: string, key: string): void {
  updateSession(filePath, ({ runs }) => {
    const run = runs[key]
    return run ? { runs: { ...runs, [key]: { ...run, outputs: [], committed: true } } } : {}
  })
}

/** Forgets finished runs, e.g. after Clear All Outputs; the executing run keeps streaming. */
export function forgetFinishedRuns(filePath: string): void {
  updateSession(filePath, ({ runs }) => ({
    runs: Object.fromEntries(Object.entries(runs).filter(([, run]) => run.finishedAt === null))
  }))
}

export function stopRuns(session: NotebookKernelSession, extraOutputs: NotebookOutput[] = []) {
  const key = runningCellKey(session)
  const run = key === null ? null : session.runs[key]
  return {
    queue: [],
    interruptStalled: false,
    runs:
      key === null || !run
        ? session.runs
        : {
            ...session.runs,
            [key]: { ...run, outputs: [...run.outputs, ...extraOutputs], finishedAt: Date.now() }
          }
  }
}

/** Orca's own notices (no Python, install failures) are written as markdown outputs of the cell. */
export function noticeOutput(markdown: string): NotebookOutput {
  return { output_type: 'display_data', data: { 'text/markdown': markdown }, metadata: {} }
}

export function fenced(text: string): string {
  return text ? `\n\n\`\`\`\n${text}\n\`\`\`` : ''
}

export function applyNotebookFrame(
  filePath: string,
  frame: KernelFrame,
  pump: (filePath: string) => void
): void {
  const session = getSession(filePath)
  if (frame.type === 'exit') {
    const died = translate('auto.components.editor.IpynbViewer.kernelDied', 'The kernel died.')
    updateSession(filePath, (current) => ({
      ...stopRuns(current, [noticeOutput(died + fenced(frame.detail))]),
      status: 'dead'
    }))
    return
  }
  const key = runningCellKey(session)
  if (key === null) {
    return
  }
  if (frame.type === 'done') {
    updateSession(filePath, ({ queue, runs }) => ({
      // Like Jupyter, an error (including an interrupt) cancels the cells queued after it.
      queue: frame.status === 'ok' ? queue : [],
      interruptStalled: false,
      runs: {
        ...runs,
        [key]: { ...runs[key], executionCount: frame.execution_count, finishedAt: Date.now() }
      }
    }))
    pump(filePath)
    return
  }
  const next = applyKernelOutput(session.runs[key], frame.type, frame.content)
  if (next !== session.runs[key]) {
    updateSession(filePath, ({ runs }) => ({ runs: { ...runs, [key]: next } }))
  }
}
