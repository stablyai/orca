import type { ChildProcess } from 'node:child_process'
import { runProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { windowsJobObjectApi } from '../../../windows/windows-job-object'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'
import { ANTIGRAVITY_VERSION_ARGS } from './antigravity-usage-command'

// Both agy usage and -p /usage can start stdio MCP servers and leave them running (#70903).
export const runWindowsAntigravityProbe: typeof runProcess = async (spec, outputCapture) => {
  if (spec.args === ANTIGRAVITY_VERSION_ARGS) {
    return runProcess(spec, outputCapture)
  }
  const api = windowsJobObjectApi()
  // Addons built before the nested launcher keep main's unjobbed probe; only a refusal fails closed.
  const job = api?.spawnSuspendedWithJobList ? WindowsKillOnCloseJob.create(api) : null
  if (!job) {
    return runProcess(spec, outputCapture)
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
