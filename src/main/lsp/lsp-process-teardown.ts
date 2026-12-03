import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  forceTerminateProcessTree,
  posixProcessGroupQuiet,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'

const DISPOSE_EXIT_TIMEOUT_MS = 500
const DISPOSE_KILL_TIMEOUT_MS = 500

/** A POSIX launcher can exit while descendants in its process group keep running. */
function processTreeGone(child: ChildProcessWithoutNullStreams): Promise<boolean> {
  if (process.platform === 'win32' || !child.pid) {
    return Promise.resolve(true)
  }
  return posixProcessGroupQuiet(child.pid)
}

function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
    child.once('exit', onExit)
  })
}

/** Waits for a graceful exit, then escalates until the launcher and its process group are gone. */
export async function terminateLspProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  if ((await waitForExit(child, DISPOSE_EXIT_TIMEOUT_MS)) && (await processTreeGone(child))) {
    return
  }
  await signalProcessTree(child, 'SIGTERM')
  if ((await waitForExit(child, DISPOSE_KILL_TIMEOUT_MS)) && (await processTreeGone(child))) {
    return
  }
  await forceTerminateProcessTree(child)
  await waitForExit(child, DISPOSE_KILL_TIMEOUT_MS)
}
