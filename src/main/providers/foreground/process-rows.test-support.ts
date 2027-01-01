import { vi } from 'vitest'
import * as processTableSnapshotReader from '#shared/process-observation/tables/process-table-snapshot-reader'
import * as terminalProcessRows from '../../pty/process-retirement/terminal-process-rows'
import type { RuntimePtyController } from '../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import * as windowsProcessTable from '../../windows/windows-process-table'

type StubProcessRow = {
  pid: number
  ppid: number
  pgid?: number
  tpgid?: number
  stat: string
  command: string
}

/** What a fresh read of this computer's processes shows, whichever platform runs the test. */
export function stubProcessRows(rows: StubProcessRow[], readMs = 0): void {
  const after = async <T>(value: T): Promise<T> => {
    await new Promise((resolve) => (readMs ? setTimeout(resolve, readMs) : resolve(undefined)))
    return value
  }
  vi.spyOn(windowsProcessTable, 'readWindowsProcessTableFresh').mockImplementation(() =>
    after(rows.map((row) => ({ ...row, name: '' })))
  )
  vi.spyOn(processTableSnapshotReader, 'getFreshShellForegroundSnapshot').mockImplementation(() =>
    after(rows)
  )
  vi.spyOn(terminalProcessRows, 'readPtyTerminalRows').mockImplementation(() => after(rows))
}

/** Claude below shell 100, as ps shows it, with or without the editor that Ctrl+G opens. */
export function stubClaudeRows(editor?: 'open', readMs?: number): void {
  const claude = { pid: 200, ppid: 100, pgid: 200, tpgid: 200, stat: 'Sl+', command: 'claude' }
  const prompt = '/tmp/claude-host-1000/claude-prompt-b13d535c-ee18-49fd-a965-55c41519b6b2.md'
  stubProcessRows(
    [
      { pid: 100, ppid: 1, pgid: 100, tpgid: 200, stat: 'Ss', command: '/bin/bash' },
      claude,
      ...(editor ? [{ ...claude, pid: 300, ppid: 200, command: `vim +1 ${prompt}` }] : [])
    ],
    readMs
  )
}

/** A terminal host that sees those processes in front of `ptyId`. */
export function claudeTerminalHost(
  ptyId: string,
  ptyIncarnationId: string
): Pick<
  RuntimePtyController,
  'supportsForegroundObservation' | 'inspectProcess' | 'confirmShellForeground' | 'listProcesses'
> {
  return {
    supportsForegroundObservation: () => true,
    confirmShellForeground: async () => false,
    listProcesses: async () => [{ id: ptyId, cwd: '', title: '', rootProcessId: 100 }],
    inspectProcess: async () => ({
      foregroundProcess: 'claude',
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId,
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: 'non-shell',
        processName: 'claude',
        tty: 'pts/3',
        foregroundPgid: 200
      }
    })
  }
}
