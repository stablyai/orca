import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { observePtyForeground } from './pty-master-foreground-observation'
import { readPtyTerminalRows, readTerminalPs, readTerminalTty } from './terminal-process-rows'

vi.mock('./terminal-process-rows', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readTerminalTty: vi.fn(),
  readPtyTerminalRows: vi.fn(),
  readTerminalPs: vi.fn()
}))

const platform = process.platform

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

// A shell (2) leading its session on pts/0, with claude (3) in the foreground group.
const SANDBOX_ROWS = [
  { pid: 2, ppid: 1, pgid: 2, tpgid: 3, stat: 'Ss', tty: 'pts/0', command: 'bash' },
  { pid: 3, ppid: 2, pgid: 3, tpgid: 3, stat: 'S+', tty: 'pts/0', command: 'claude' }
]

// The master refuses tcgetpgrp, as gVisor's does for a caller outside the session.
const refusingMaster = {
  pid: 2,
  fd: 9,
  ptsName: '/dev/pts/0',
  getForegroundProcessGroup: () => null
}

describe('observePtyForeground when the master refuses tcgetpgrp', () => {
  beforeEach(() => {
    vi.mocked(readPtyTerminalRows).mockResolvedValue(SANDBOX_ROWS)
  })
  afterEach(() => {
    setPlatform(platform)
    vi.resetAllMocks()
  })

  it('reads the foreground group from the process table on Linux', async () => {
    setPlatform('linux')
    vi.mocked(readTerminalTty).mockResolvedValue('pts/0')
    vi.mocked(readTerminalPs).mockResolvedValue('    3 pts/0\n')

    const sample = await observePtyForeground(refusingMaster, () => true)

    expect(sample).toMatchObject({
      verdict: 'observed',
      source: 'posix-process-table',
      foregroundKind: 'non-shell',
      foregroundPgid: 3,
      tty: 'pts/0'
    })
  })

  it('stays unverifiable when the process table shows no terminal either', async () => {
    // Older gVisor prints `?` for every tty, which names no terminal.
    setPlatform('linux')
    vi.mocked(readTerminalTty).mockResolvedValue(null)

    const sample = await observePtyForeground(refusingMaster, () => true)

    expect(sample).toEqual({ verdict: 'unverifiable', reason: 'terminal_unavailable' })
  })

  it('keeps reporting the master as unavailable off Linux', async () => {
    setPlatform('darwin')

    const sample = await observePtyForeground(refusingMaster, () => true)

    expect(sample).toEqual({ verdict: 'unverifiable', reason: 'master_unavailable' })
    expect(readTerminalTty).not.toHaveBeenCalled()
  })
})
