import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  forceTerminateProcessTree,
  posixProcessGroupQuiet,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import type { WindowsKillOnCloseJob } from '../windows/windows-kill-on-close-job'

const DISPOSE_EXIT_TIMEOUT_MS = 500
const DISPOSE_KILL_TIMEOUT_MS = 500

/** 'unverified': part of the tree may have outlived disposal, or nothing could confirm it exited. */
export type LspTeardownResult = 'contained' | 'unverified'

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
): Promise<LspTeardownResult> {
  if (job && !job.unassigned) {
    await waitForExit(child, DISPOSE_EXIT_TIMEOUT_MS)
    // Terminate even if the root exited early, so detached Windows descendants are reaped too.
    job.terminate()
    const exited = await waitForExit(child, DISPOSE_KILL_TIMEOUT_MS)
    // A root assigned after it started could have started a child outside the job first.
    return exited && job.heldFromStart ? 'contained' : 'unverified'
  }
  job?.terminate()
  // Windows can't list what an exited root left behind, so a job-less tree is never verified.
  const settled = async (timeoutMs: number): Promise<boolean> =>
    (await waitForExit(child, timeoutMs)) && (await processTreeGone(child))
  const verdict = (): LspTeardownResult =>
    process.platform === 'win32' ? 'unverified' : 'contained'
  if (await settled(DISPOSE_EXIT_TIMEOUT_MS)) {
    return verdict()
  }
  await signalProcessTree(child, 'SIGTERM')
  if (await settled(DISPOSE_KILL_TIMEOUT_MS)) {
    return verdict()
  }
  await forceTerminateProcessTree(child)
  return (await settled(DISPOSE_KILL_TIMEOUT_MS)) ? verdict() : 'unverified'
}
