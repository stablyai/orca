import { getSession, runningCellKey, updateSession } from './ipynb-kernel-store'

const INTERRUPT_STALL_MS = 10_000
const interruptTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A finished or discarded run cannot mark a later execution of the same cell as stalled. */
export function clearInterruptTimer(filePath: string): void {
  clearTimeout(interruptTimers.get(filePath))
  interruptTimers.delete(filePath)
}

export function interruptKernel(filePath: string): void {
  const key = runningCellKey(getSession(filePath))
  void window.api.notebook.interrupt({ filePath })
  if (key === null || interruptTimers.has(filePath)) {
    return
  }
  interruptTimers.set(
    filePath,
    setTimeout(() => {
      interruptTimers.delete(filePath)
      if (runningCellKey(getSession(filePath)) === key) {
        updateSession(filePath, () => ({ interruptStalled: true }))
      }
    }, INTERRUPT_STALL_MS)
  )
}
