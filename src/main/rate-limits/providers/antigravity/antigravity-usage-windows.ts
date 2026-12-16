import type { ChildProcess } from 'node:child_process'
import { finished } from 'node:stream/promises'
import { runProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { windowsJobObjectApi } from '../../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'
import { ANTIGRAVITY_VERSION_ARGS } from './antigravity-usage-command'

const OUTPUT_DRAIN_TIMEOUT_MS = 1_000

// Both agy usage and -p /usage can start stdio MCP servers and leave them running (#70903).
export const runWindowsAntigravityProbe: typeof runProcess = async (spec, outputCapture) => {
  if (spec.signal?.aborted || spec.args === ANTIGRAVITY_VERSION_ARGS) {
    return runProcess(spec, outputCapture)
  }
  const api = windowsJobObjectApi()
  // Keep the ordinary launch only for addons that predate nested jobs.
  if (!api?.spawnSuspendedWithJobList) {
    return runProcess(spec, outputCapture)
  }
  const job = WindowsKillOnCloseJob.create(api)
  if (!job) {
    throw new Error('Could not create a Windows job for the Antigravity usage probe')
  }

  const stop = async (child: ChildProcess): Promise<boolean> => {
    if (!job.terminate()) {
      return forceTerminateProcessTree(child)
    }
    // Process Host snapshots both pipes when this resolves. A billed turn can still be in
    // stdout and a browser sign-in prompt in stderr, even if the other pipe has closed.
    const options = {
      writable: false,
      cleanup: true,
      signal: AbortSignal.timeout(OUTPUT_DRAIN_TIMEOUT_MS)
    }
    await Promise.allSettled([
      child.stdout && finished(child.stdout, options),
      child.stderr && finished(child.stderr, options)
    ])
    return true
  }
  try {
    return await runProcess(
      {
        ...spec,
        launch: (launchSpec) => {
          const child = job.spawnContained(launchSpec)
          // An inherited output pipe can keep close pending until the MCP server exits.
          child.once('exit', () => job.terminate())
          return { child, withdrawPendingLaunch: () => {} }
        },
        terminationBarrier: { signal: stop, force: stop }
      },
      outputCapture
    )
  } finally {
    job.terminate()
  }
}
