import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  forceTerminateProcessTree,
  posixProcessGroupQuiet,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { WindowsKillOnCloseJob } from '../windows/windows-kill-on-close-job'

const DISPOSE_EXIT_TIMEOUT_MS = 500
const DISPOSE_KILL_TIMEOUT_MS = 500

/** Owns the Windows launcher and detached descendants before any can escape on early exit. */
export function attachWindowsLspJob(
  child: ChildProcessWithoutNullStreams
): WindowsKillOnCloseJob | null {
  if (process.platform !== 'win32' || child.pid === undefined) {
    return null
  }
  const job = WindowsKillOnCloseJob.create()
  if (!job) {
    return null
  }
  if (!job.assign(child.pid)) {
    job.terminate()
    return null
  }
  return job
}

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
export async function terminateLspProcess(
  child: ChildProcessWithoutNullStreams,
  job: WindowsKillOnCloseJob | null = null
): Promise<void> {
  if (job) {
    await waitForExit(child, DISPOSE_EXIT_TIMEOUT_MS)
    // Terminate even if the root exited early, so detached Windows descendants are reaped too.
    job.terminate()
    await waitForExit(child, DISPOSE_KILL_TIMEOUT_MS)
    return
  }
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
