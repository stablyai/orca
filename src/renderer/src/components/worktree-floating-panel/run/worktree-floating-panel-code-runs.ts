import { useSyncExternalStore } from 'react'
import type { CapturedCommandOutput } from '../../../../../shared/terminal/output/terminal-osc133-command-output-capture'
import { runCommandInWorktreeFloatingPanel } from './run-command-in-worktree-floating-panel'

export type CodeBlockRun =
  | { status: 'running'; cancel: () => void }
  | { status: 'done'; result: CapturedCommandOutput }

const MAX_FINISHED_RUNS = 100

// Outside React: a run outlives its code block leaving the transcript window, or the chat closing.
const runs = new Map<string, CodeBlockRun>()
const listeners = new Set<() => void>()

function setRun(runKey: string, run: CodeBlockRun | null): void {
  runs.delete(runKey)
  if (run) {
    runs.set(runKey, run)
  }
  // Oldest results go first; a running entry stays until its command ends.
  for (const [key, entry] of runs) {
    if (runs.size <= MAX_FINISHED_RUNS) {
      break
    }
    if (entry.status === 'done') {
      runs.delete(key)
    }
  }
  listeners.forEach((listener) => listener())
}

/** Runs a code block's command in the worktree's floating panel. A run that ends without a result
 *  (cancelled, its terminal closed, or a failed step) leaves the block as if never run. */
export function startCodeBlockRun(runKey: string, worktreeId: string, command: string): void {
  const run = runCommandInWorktreeFloatingPanel(worktreeId, command)
  if (!run) {
    return
  }
  const entry: CodeBlockRun = { status: 'running', cancel: run.cancel }
  setRun(runKey, entry)
  const settle = (result: CapturedCommandOutput | null): void => {
    // A newer run of this block owns its state now.
    if (runs.get(runKey) === entry) {
      setRun(runKey, result ? { status: 'done', result } : null)
    }
  }
  void run.finished.then(settle, () => settle(null))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCodeBlockRun(runKey: string): CodeBlockRun | null {
  return useSyncExternalStore(subscribe, () => runs.get(runKey) ?? null)
}
