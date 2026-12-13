import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPtyForegroundResolver } from '../../daemon/pty-subprocess/spawn-file-foreground-process'
import { isMsysExecShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import type * as ConsoleAttachedProcesses from './windows/console-attached-processes'
import { confirmFreshPtyForeground } from './pty-confirmation'

type Row = { pid: number; ppid: number; name: string; command: string; creationTimeMs?: number }

const mocks = vi.hoisted(
  (): {
    rows: Row[]
    jobProcessIds: ReadonlySet<number> | null
    consoleProcessIds: ReadonlySet<number> | null
    readJobCalls: number
    readConsoleCalls: number
  } => ({
    rows: [],
    jobProcessIds: null,
    consoleProcessIds: null,
    readJobCalls: 0,
    readConsoleCalls: 0
  })
)

vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessTableFresh: async () => mocks.rows,
  readWindowsProcessTable: async () => mocks.rows
}))

vi.mock('./windows/pty-job-membership', () => ({
  isWindowsPtyJobReadable: () => true,
  readWindowsPtyJobProcessIdsAsync: async () => {
    mocks.readJobCalls += 1
    return mocks.jobProcessIds
  }
}))

vi.mock('./windows/console-attached-processes', async (importOriginal) => {
  const actual = await importOriginal<typeof ConsoleAttachedProcesses>()
  return {
    ...actual,
    readWindowsConsoleAttachedProcessIds: async () => {
      mocks.readConsoleCalls += 1
      return mocks.consoleProcessIds
    }
  }
})

describe('isMsysExecShellProcess', () => {
  it('matches MSYS/Cygwin shells and rejects native Windows shells', () => {
    expect(isMsysExecShellProcess('bash.exe')).toBe(true)
    expect(isMsysExecShellProcess('"C:\\Program Files\\Git\\bin\\bash.exe"')).toBe(true)
    expect(isMsysExecShellProcess('/usr/bin/sh')).toBe(true)
    expect(isMsysExecShellProcess('zsh.exe')).toBe(true)
    expect(isMsysExecShellProcess('dash.exe')).toBe(true)
    expect(isMsysExecShellProcess('pwsh.exe')).toBe(false)
    expect(isMsysExecShellProcess('powershell.exe')).toBe(false)
    expect(isMsysExecShellProcess('cmd.exe')).toBe(false)
    expect(isMsysExecShellProcess('claude.exe')).toBe(false)
  })
})

describe('confirmFreshPtyForeground with MSYS exec orphans on Windows', () => {
  let platformDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    mocks.rows = []
    mocks.jobProcessIds = null
    mocks.consoleProcessIds = null
    mocks.readJobCalls = 0
    mocks.readConsoleCalls = 0
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })

  afterEach(() => {
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  it('passes job membership once and resolves a Git Bash exec-env orphaned Claude in both standard and spawn-file PTYs', async () => {
    const rootPid = 91_000
    const innerBashPid = 91_001
    const envPid = 91_200
    const claudePid = 91_201
    mocks.rows = [
      {
        pid: rootPid,
        ppid: 99,
        name: 'bash.exe',
        command: '"C:\\Program Files\\Git\\bin\\bash.exe"',
        creationTimeMs: 10_000
      },
      {
        pid: innerBashPid,
        ppid: rootPid,
        name: 'bash.exe',
        command: '"C:\\Program Files\\Git\\usr\\bin\\bash.exe"',
        creationTimeMs: 10_050
      },
      {
        pid: envPid,
        ppid: 91_199,
        name: 'env.exe',
        command: 'env.exe -u CLAUDE_CODE_OAUTH_TOKEN claude',
        creationTimeMs: 10_500
      },
      {
        pid: claudePid,
        ppid: envPid,
        name: 'claude.exe',
        command: 'claude.exe --resume',
        creationTimeMs: 10_550
      }
    ]
    const allPids = new Set(mocks.rows.map((row) => row.pid))
    mocks.jobProcessIds = allPids
    mocks.consoleProcessIds = allPids

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: confirmFreshPtyForeground reads only pid and processNameIsSpawnFile.
    const spawnFileProc = { pid: rootPid, processNameIsSpawnFile: true } as unknown as IPty
    const confirmed = await confirmFreshPtyForeground({
      process: spawnFileProc,
      fallbackProcess: 'bash.exe',
      contextPaths: undefined,
      decision: false,
      anchor: null
    })
    expect(confirmed.processName).toBe('claude')
    expect(confirmed.resolution).toMatchObject({
      available: true,
      processName: 'claude',
      processId: claudePid
    })
    expect(mocks.readJobCalls).toBe(1)

    const decided = await confirmFreshPtyForeground({
      process: spawnFileProc,
      fallbackProcess: 'bash.exe',
      contextPaths: undefined,
      decision: true,
      anchor: null
    })
    expect(decided.processName).toBe('claude')
    expect(mocks.readJobCalls).toBe(2)
    // Reuses the cached console read across both confirmations for the unchanged candidate set.
    expect(mocks.readConsoleCalls).toBe(1)
  })

  it('supplies job and console verification from createPtyForegroundResolver for periodic Git Bash polls', async () => {
    const rootPid = 92_000
    const innerBashPid = 92_001
    const envPid = 92_200
    const claudePid = 92_201
    mocks.rows = [
      {
        pid: rootPid,
        ppid: 99,
        name: 'bash.exe',
        command: '"C:\\Program Files\\Git\\bin\\bash.exe"',
        creationTimeMs: 20_000
      },
      {
        pid: innerBashPid,
        ppid: rootPid,
        name: 'bash.exe',
        command: '"C:\\Program Files\\Git\\usr\\bin\\bash.exe"',
        creationTimeMs: 20_050
      },
      {
        pid: envPid,
        ppid: 92_199,
        name: 'env.exe',
        command: 'env.exe -u CLAUDE_CODE_OAUTH_TOKEN claude',
        creationTimeMs: 20_500
      },
      {
        pid: claudePid,
        ppid: envPid,
        name: 'claude.exe',
        command: 'claude.exe --resume',
        creationTimeMs: 20_550
      }
    ]
    const allPids = new Set(mocks.rows.map((row) => row.pid))
    mocks.jobProcessIds = allPids
    mocks.consoleProcessIds = allPids

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createPtyForegroundResolver reads only pid and processNameIsSpawnFile.
    const proc = { pid: rootPid, processNameIsSpawnFile: true } as unknown as IPty
    const resolve = createPtyForegroundResolver(proc)
    await expect(resolve(rootPid, 'bash.exe')).resolves.toMatchObject({
      available: true,
      processName: 'claude',
      processId: claudePid
    })
    expect(mocks.readJobCalls).toBe(1)
    expect(mocks.readConsoleCalls).toBe(1)
  })
})
