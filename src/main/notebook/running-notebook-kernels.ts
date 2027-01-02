import { realpath } from 'node:fs/promises'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'

type RunningNotebookKernel = {
  cwd: string
  python: string
  shutdown: () => void
  exited: Promise<void>
}

const running = new Set<RunningNotebookKernel>()

/** Main tracks kernels itself: a workspace delete runs before its window closes the notebook tab. */
export function trackRunningNotebookKernel(kernel: RunningNotebookKernel): void {
  running.add(kernel)
  void kernel.exited.then(() => running.delete(kernel))
}

/** A quit ends every kernel, and a notebook's variables exist only there. */
export function hasRunningNotebookKernels(): boolean {
  return running.size > 0
}

/** Windows cannot delete a folder that is a process's cwd or a running interpreter's directory. */
export async function shutdownNotebookKernelsUnder(rootPath: string): Promise<void> {
  if (running.size === 0) {
    return
  }
  const roots = [rootPath, await realpath(rootPath).catch(() => rootPath)]
  const doomed = [...running].filter((kernel) =>
    roots.some(
      (root) => isPathInsideOrEqual(root, kernel.cwd) || isPathInsideOrEqual(root, kernel.python)
    )
  )
  for (const kernel of doomed) {
    kernel.shutdown()
  }
  await Promise.all(doomed.map((kernel) => kernel.exited))
}

/** Stops every running kernel on backend shutdown so no kernel can outlive Orca. */
export async function shutdownAllRunningNotebookKernels(): Promise<void> {
  if (running.size === 0) {
    return
  }
  const doomed = [...running]
  for (const kernel of doomed) {
    kernel.shutdown()
  }
  await Promise.all(doomed.map((kernel) => kernel.exited))
}
