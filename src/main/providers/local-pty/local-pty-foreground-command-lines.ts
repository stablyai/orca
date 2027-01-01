import { getFreshProcessTableSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import type {
  PtyChildProcessVerdict,
  TerminalProcessInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type * as pty from 'node-pty'
import { ptyShellProcessId } from '../../windows/windows-pty-job'
import { selectForegroundGroupCommandLines } from '../foreground/remote-evidence'

export async function readLocalPtyForegroundCommandLines(
  proc: pty.IPty,
  foregroundProcess: string | null
): Promise<readonly string[] | undefined> {
  if (process.platform === 'win32' || !foregroundProcess) {
    return undefined
  }
  const shellPid = ptyShellProcessId(proc)
  if (!shellPid) {
    return undefined
  }
  const rows = await getFreshProcessTableSnapshot().catch(() => [])
  if (rows.length === 0) {
    return undefined
  }
  return selectForegroundGroupCommandLines(rows, shellPid, foregroundProcess)
}

/** Read argv after an earlier ownership check, then re-prove PTY ownership before publishing it. */
export async function readOwnedLocalPtyForegroundCommandLines(
  input: {
    id: string
    proc: pty.IPty
    incarnation: string | undefined
    foregroundProcess: string | null
    childProcessEvidence: PtyChildProcessVerdict
  },
  deps: {
    readCommandLines: (
      proc: pty.IPty,
      foreground: string | null
    ) => Promise<readonly string[] | undefined>
    getProcess: (id: string) => pty.IPty | undefined
    getIncarnation: (id: string) => string | undefined
  }
): Promise<TerminalProcessInspection> {
  const foregroundCommandLines = await deps.readCommandLines(input.proc, input.foregroundProcess)
  if (
    deps.getProcess(input.id) !== input.proc ||
    deps.getIncarnation(input.id) !== input.incarnation
  ) {
    return {
      foregroundProcess: null,
      hasChildProcesses: true,
      childProcessEvidence: 'unverifiable'
    }
  }
  return {
    foregroundProcess: input.foregroundProcess,
    hasChildProcesses: input.childProcessEvidence !== 'no-children',
    childProcessEvidence: input.childProcessEvidence,
    ...(foregroundCommandLines ? { foregroundCommandLines } : {})
  }
}
