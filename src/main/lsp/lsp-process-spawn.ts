import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process'
import { win32 } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpec } from '@orca/process-host/process-spec'
import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import { WindowsKillOnCloseJob } from '../windows/windows-kill-on-close-job'

export type LspProcess = {
  child: ChildProcessWithoutNullStreams
  job: WindowsKillOnCloseJob | null
}

function hasPipes(child: ChildProcess): child is ChildProcessWithoutNullStreams {
  return child.stdin !== null && child.stdout !== null && child.stderr !== null
}

/** On Windows the launcher starts suspended in a kill-on-close job, so every process it starts
 *  is a member; the job falls back to assigning it right after an ordinary spawn. */
export function spawnLspProcess(spec: PipedProcessSpec): LspProcess {
  // The suspended start takes only an explicit pipe triple.
  const piped: PipedProcessSpec = { ...spec, stdio: ['pipe', 'pipe', 'pipe'] }
  if (process.platform !== 'win32') {
    return { child: spawnProcess(piped), job: null }
  }
  // The suspended start searches cwd (the workspace) first for a bare program; only take absolute ones.
  const startSuspended = win32.isAbsolute(resolveSpawn(piped, 'win32').file)
  const job = WindowsKillOnCloseJob.create(undefined, { startSuspended })
  if (!job) {
    return { child: spawnProcess(piped), job: null }
  }
  const child = job.spawn(piped)
  if (!hasPipes(child)) {
    job.terminate()
    throw new Error('LSP server started without stdio pipes')
  }
  return { child, job }
}
