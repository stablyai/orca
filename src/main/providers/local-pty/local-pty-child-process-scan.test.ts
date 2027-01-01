import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { WindowsProcessRow } from '../../windows/windows-process-table'
import { inspectLocalPtyChildProcesses } from './local-pty-foreground-inspection'
import {
  clearPtyState,
  ptyProcesses,
  ptyReportsChildExitStatus,
  ptyShellPath,
  ptyWslDistroById
} from './local-pty-provider-state'

const PTY_ID = 'local-pty-shell-replace'
const SHELL_PID = 999_999_011
const CHILD_PID = 999_999_012
const GRANDCHILD_PID = 999_999_013
const strictTable = vi.hoisted((): { mock: Mock } => ({ mock: vi.fn() }))
const windowsMocks = vi.hoisted(() => ({
  jobMembers: vi.fn(),
  shellPid: vi.fn(),
  identityTable: vi.fn(),
  commandTable: vi.fn()
}))

vi.mock(
  '#shared/process-observation/tables/process-table-snapshot-reader',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStrictProcessTableSnapshotWithAge: () => strictTable.mock()
  })
)

vi.mock('../foreground/windows/pty-job-membership', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWindowsPtyJobProcessIdsAsync: () => windowsMocks.jobMembers()
}))

vi.mock('../../windows/windows-pty-job', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ptyShellProcessId: () => windowsMocks.shellPid()
}))

vi.mock('../../windows/windows-process-table', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWindowsProcessIdentityTable: () => windowsMocks.identityTable(),
  readWindowsProcessIdentityTableFresh: () => windowsMocks.identityTable(),
  readWindowsProcessTable: () => windowsMocks.commandTable(),
  readWindowsProcessTableFresh: () => windowsMocks.commandTable()
}))

function createStubLocalPty(pid: number, processName: string): IPty {
  const disposable = { dispose: () => {} }
  return {
    pid,
    cols: 80,
    rows: 24,
    process: processName,
    handleFlowControl: false,
    onData: () => disposable,
    onExit: () => disposable,
    resize: () => {},
    clear: () => {},
    write: () => {},
    kill: () => {},
    pause: () => {},
    resume: () => {}
  }
}

describe('inspectLocalPtyChildProcesses live shell resolution', () => {
  let platformDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    strictTable.mock.mockReset()
    windowsMocks.jobMembers.mockReset()
    windowsMocks.shellPid.mockReset()
    windowsMocks.identityTable.mockReset()
    windowsMocks.commandTable.mockReset()
    ptyProcesses.set(PTY_ID, createStubLocalPty(SHELL_PID, 'bash'))
    ptyShellPath.set(PTY_ID, '/bin/zsh')
    ptyReportsChildExitStatus.set(PTY_ID, true)
  })

  afterEach(() => {
    clearPtyState(PTY_ID)
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  it('detects background children and preserves idle state after in-place exec shell replacement', async () => {
    const replacedWithChild: ProcessTableRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        pgid: SHELL_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'Ss+',
        command: 'bash'
      },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        pgid: CHILD_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'S',
        command: 'sleep 600'
      }
    ]
    strictTable.mock.mockResolvedValue({ rows: replacedWithChild, capturedAgeMs: 5 })

    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true)).toBe('children')

    strictTable.mock.mockResolvedValue({ rows: [replacedWithChild[0]], capturedAgeMs: 5 })

    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true)).toBe(
      'no-children'
    )
  })

  it('excludes idle interactive nested shell chains only when ignoreIdleNestedShells is enabled', async () => {
    const idleNestedBash: ProcessTableRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        pgid: SHELL_PID,
        tpgid: CHILD_PID,
        tty: 'ttys001',
        stat: 'Ss',
        command: '-zsh'
      },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        pgid: CHILD_PID,
        tpgid: CHILD_PID,
        tty: 'ttys001',
        stat: 'S+',
        command: 'bash'
      }
    ]
    strictTable.mock.mockResolvedValue({ rows: idleNestedBash, capturedAgeMs: 5 })

    // Conservative scan keeps nested bash as a live child.
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, false)).toBe(
      'children'
    )
    // Keep-awake scan treats idle interactive nested bash as idle.
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'no-children'
    )

    // Deeper interactive nested chain: zsh -> bash -l -> fish.
    strictTable.mock.mockResolvedValue({
      rows: [
        { ...idleNestedBash[0], tpgid: GRANDCHILD_PID },
        { ...idleNestedBash[1], tpgid: GRANDCHILD_PID, stat: 'S', command: 'bash -l' },
        {
          pid: GRANDCHILD_PID,
          ppid: CHILD_PID,
          pgid: GRANDCHILD_PID,
          tpgid: GRANDCHILD_PID,
          tty: 'ttys001',
          stat: 'S+',
          command: 'fish'
        }
      ],
      capturedAgeMs: 5
    })
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'no-children'
    )

    // Non-interactive scripts / commands stay active even with zero grandchildren.
    for (const command of ['bash script.sh', "sh -c 'while true; do :; done'"]) {
      strictTable.mock.mockResolvedValue({
        rows: [idleNestedBash[0], { ...idleNestedBash[1], command }],
        capturedAgeMs: 5
      })
      expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
        'children'
      )
    }

    // Nested interactive shell with a background child stays active.
    strictTable.mock.mockResolvedValue({
      rows: [
        ...idleNestedBash,
        {
          pid: GRANDCHILD_PID,
          ppid: CHILD_PID,
          pgid: GRANDCHILD_PID,
          tpgid: CHILD_PID,
          tty: 'ttys001',
          stat: 'S',
          command: 'sleep 600'
        }
      ],
      capturedAgeMs: 5
    })
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'children'
    )

    // CPU-busy (R+) and uninterruptible (D+) nested interactive shells stay active; sleeping (I+) stays idle.
    for (const busyStat of ['R+', 'D+']) {
      strictTable.mock.mockResolvedValue({
        rows: [idleNestedBash[0], { ...idleNestedBash[1], stat: busyStat }],
        capturedAgeMs: 5
      })
      expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
        'children'
      )
    }

    strictTable.mock.mockResolvedValue({
      rows: [idleNestedBash[0], { ...idleNestedBash[1], stat: 'I+' }],
      capturedAgeMs: 5
    })
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'no-children'
    )
  })

  it('handles Windows idle nested shells and WSL panes for keep-awake polls while leaving conservative scans active', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    ptyProcesses.set(PTY_ID, createStubLocalPty(SHELL_PID, 'cmd.exe'))
    ptyShellPath.set(PTY_ID, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe')
    windowsMocks.shellPid.mockReturnValue(SHELL_PID)

    // 1. pwsh.exe -> idle interactive cmd.exe
    const idleNestedRows: WindowsProcessRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        name: 'pwsh.exe',
        command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"',
        creationTimeMs: 1_000
      },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        name: 'cmd.exe',
        command: 'C:\\Windows\\System32\\cmd.exe',
        creationTimeMs: 2_000
      }
    ]
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID, CHILD_PID]))
    windowsMocks.identityTable.mockResolvedValue(idleNestedRows)
    windowsMocks.commandTable.mockResolvedValue(idleNestedRows)

    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'no-children'
    )
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, false)).toBe(
      'children'
    )

    // 2. Scripted nested shell and unreadable command line stay active.
    const scriptedRows: WindowsProcessRow[] = [
      idleNestedRows[0],
      { ...idleNestedRows[1], command: 'C:\\Windows\\System32\\cmd.exe /c build.bat' }
    ]
    windowsMocks.identityTable.mockResolvedValue(scriptedRows)
    windowsMocks.commandTable.mockResolvedValue(scriptedRows)
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'children'
    )

    const unreadableRows: WindowsProcessRow[] = [
      idleNestedRows[0],
      { ...idleNestedRows[1], command: 'cmd.exe', commandLineUnavailable: true }
    ]
    windowsMocks.identityTable.mockResolvedValue(unreadableRows)
    windowsMocks.commandTable.mockResolvedValue(unreadableRows)
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'children'
    )

    // 3. Idle WSL terminal: unverifiable for keep-awake, conservative children otherwise.
    ptyProcesses.set(PTY_ID, createStubLocalPty(SHELL_PID, 'wsl.exe'))
    ptyShellPath.set(PTY_ID, 'C:\\Windows\\System32\\wsl.exe')
    ptyWslDistroById.set(PTY_ID, 'Ubuntu')
    const wslRows: WindowsProcessRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        name: 'wsl.exe',
        command: 'C:\\Windows\\System32\\wsl.exe -d Ubuntu',
        creationTimeMs: 1_000
      }
    ]
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID]))
    windowsMocks.identityTable.mockResolvedValue(wslRows)
    windowsMocks.commandTable.mockResolvedValue(wslRows)

    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, true)).toBe(
      'unverifiable'
    )
    expect(await inspectLocalPtyChildProcesses(PTY_ID, false, false, false, true, false)).toBe(
      'children'
    )
  })
})
