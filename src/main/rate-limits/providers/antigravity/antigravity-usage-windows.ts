import type { ChildProcess } from 'node:child_process'
import { runProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'

// Both agy usage and -p /usage can start stdio MCP servers and leave them running (#70903).
export const runWindowsAntigravityProbe: typeof runProcess = async (spec, outputCapture) => {
  if (spec.args?.[0] === '--version') {
    return runProcess(spec, outputCapture)
  }
  const job = WindowsKillOnCloseJob.create()
  if (!job) {
    throw new Error('Could not create a Windows job for the Antigravity usage probe')
  }

  const stop = (child: ChildProcess) =>
    job.terminate() ? Promise.resolve(true) : forceTerminateProcessTree(child)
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
