import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { inspectLocalPtyChildProcesses } from './local-pty-foreground-inspection'
import {
  clearPtyState,
  ptyProcesses,
  ptyReportsChildExitStatus,
  ptyShellPath
} from './local-pty-provider-state'

const PTY_ID = 'local-pty-shell-replace'
const SHELL_PID = 999_999_011
const CHILD_PID = 999_999_012
const GRANDCHILD_PID = 999_999_013
const strictTable = vi.hoisted((): { mock: Mock } => ({ mock: vi.fn() }))

vi.mock(
  '#shared/process-observation/tables/process-table-snapshot-reader',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStrictProcessTableSnapshotWithAge: () => strictTable.mock()
  })
)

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
  })
})
