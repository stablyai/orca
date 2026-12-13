import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveWindowsAgentForegroundProcessWithAvailability } from './agent-process'

type Row = { pid: number; ppid: number; name: string; command: string; creationTimeMs?: number }
const host = vi.hoisted((): { rows: Row[] } => ({ rows: [] }))

vi.mock('../../../windows/windows-process-table', () => ({
  readWindowsProcessTableFresh: async () => host.rows,
  readWindowsProcessTable: async () => host.rows
}))

const BASH_CREATED_MS = 10_000
let nextPaneBasePid = 81_000

function createGitBashPaneRows(basePid: number): {
  rootPid: number
  shellRows: Row[]
  envPid: number
  claudePid: number
  deadStubPid: number
  claudeRows: Row[]
} {
  const rootPid = basePid
  const innerBashPid = basePid + 1
  const deadStubPid = basePid + 199
  const envPid = basePid + 200
  const claudePid = basePid + 201
  const shellRows: Row[] = [
    {
      pid: rootPid,
      ppid: 99,
      name: 'bash.exe',
      command: '"C:\\Program Files\\Git\\bin\\bash.exe"',
      creationTimeMs: BASH_CREATED_MS
    },
    {
      pid: innerBashPid,
      ppid: rootPid,
      name: 'bash.exe',
      command: '"C:\\Program Files\\Git\\usr\\bin\\bash.exe" --rcfile C:/rc',
      creationTimeMs: BASH_CREATED_MS + 50
    }
  ]
  // Matches #66274: Orca's managed Claude shell function runs `exec env -u ... claude`,
  // whose MSYS fork stub exits and leaves `env.exe -> claude.exe` orphaned from `bash.exe`.
  const claudeRows: Row[] = [
    ...shellRows,
    {
      pid: envPid,
      ppid: deadStubPid,
      name: 'env.exe',
      command:
        '"C:\\Program Files\\Git\\usr\\bin\\env.exe" -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR=C:/p claude',
      creationTimeMs: BASH_CREATED_MS + 500
    },
    {
      pid: claudePid,
      ppid: envPid,
      name: 'claude.exe',
      command: '"C:\\Users\\dev\\.local\\bin\\claude.exe" --resume',
      creationTimeMs: BASH_CREATED_MS + 550
    }
  ]
  return { rootPid, shellRows, envPid, claudePid, deadStubPid, claudeRows }
}

describe('resolveWindowsAgentForegroundProcessWithAvailability behind an MSYS exec', () => {
  beforeEach(() => {
    host.rows = []
    nextPaneBasePid += 1_000
    vi.useFakeTimers({ toFake: ['performance'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('finds a Claude orphan via job membership and reuses the cached console verification', async () => {
    const { rootPid, claudePid, claudeRows } = createGitBashPaneRows(nextPaneBasePid)
    host.rows = claudeRows
    const jobProcessIds = new Set(host.rows.map((row) => row.pid))
    const readConsole = vi.fn(async () => new Set(host.rows.map((row) => row.pid)))

    for (let check = 0; check < 3; check++) {
      await expect(
        resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
          fresh: true,
          jobProcessIds,
          readWindowsConsoleAttachedProcessIds: readConsole
        })
      ).resolves.toEqual({
        available: true,
        processName: 'claude',
        processId: claudePid,
        processCreationTimeMs: BASH_CREATED_MS + 550
      })
      vi.advanceTimersByTime(2_000)
    }

    expect(readConsole).toHaveBeenCalledTimes(1)
  })

  it('skips the console helper on an idle Git Bash pane whose job has no agent orphans', async () => {
    const { rootPid, shellRows } = createGitBashPaneRows(nextPaneBasePid)
    host.rows = shellRows
    const jobProcessIds = new Set(host.rows.map((row) => row.pid))
    const readConsole = vi.fn(async () => new Set(host.rows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        jobProcessIds,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({ available: true, processName: null })

    expect(readConsole).not.toHaveBeenCalled()
  })

  it('rejects a job-orphaned agent that is not attached to the pane console', async () => {
    const { rootPid, shellRows, claudeRows } = createGitBashPaneRows(nextPaneBasePid)
    host.rows = claudeRows
    const jobProcessIds = new Set(host.rows.map((row) => row.pid))
    const readConsole = vi.fn(async () => new Set(shellRows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        jobProcessIds,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({ available: true, processName: null })
  })

  it('falls back to console-attached MSYS orphans when job membership is unavailable', async () => {
    const { rootPid, shellRows, deadStubPid } = createGitBashPaneRows(nextPaneBasePid)
    const cursorDir = String.raw`C:\Users\dev\AppData\Local\cursor-agent`
    const shPid = rootPid + 300
    const cmdPid = rootPid + 301
    const nodePid = rootPid + 302
    host.rows = [
      ...shellRows,
      {
        pid: shPid,
        ppid: deadStubPid,
        name: 'sh.exe',
        command: String.raw`"C:\Program Files\Git\usr\bin\sh.exe" /c/Users/dev/AppData/Local/cursor-agent/cursor-agent`,
        creationTimeMs: BASH_CREATED_MS + 400
      },
      {
        pid: cmdPid,
        ppid: shPid,
        name: 'cmd.exe',
        command: `cmd.exe /c ${cursorDir}\\cursor-agent.cmd`,
        creationTimeMs: BASH_CREATED_MS + 450
      },
      {
        pid: nodePid,
        ppid: cmdPid,
        name: 'node.exe',
        command: `"${cursorDir}\\versions\\1\\node.exe" ${cursorDir}\\versions\\1\\index.js`,
        creationTimeMs: BASH_CREATED_MS + 500
      }
    ]
    const readConsole = vi.fn(async () => new Set(host.rows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({
      available: true,
      processName: 'cursor-agent',
      processId: nodePid,
      processCreationTimeMs: BASH_CREATED_MS + 500
    })
    expect(readConsole).toHaveBeenCalledTimes(1)
  })

  it('stays unavailable when MSYS console-orphan fallback cannot read the console', async () => {
    const { rootPid, claudeRows } = createGitBashPaneRows(nextPaneBasePid)
    host.rows = claudeRows
    const readConsole = vi.fn(async () => null)

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({ available: false, processName: null })
  })

  it('does not read the console for an idle non-MSYS native shell', async () => {
    const pwshPid = nextPaneBasePid
    host.rows = [
      {
        pid: pwshPid,
        ppid: 99,
        name: 'pwsh.exe',
        command: 'pwsh.exe',
        creationTimeMs: BASH_CREATED_MS
      }
    ]
    const readConsole = vi.fn(async () => new Set([pwshPid]))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(pwshPid, 'pwsh.exe', {
        fresh: true,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({ available: true, processName: null })
    expect(readConsole).not.toHaveBeenCalled()
  })

  it('finds an MSYS orphan that broke away from a non-MSYS root job hosting nested bash', async () => {
    const pwshPid = nextPaneBasePid
    const nestedBashPid = pwshPid + 1
    const deadStubPid = pwshPid + 199
    const envPid = pwshPid + 200
    const claudePid = pwshPid + 201
    host.rows = [
      {
        pid: pwshPid,
        ppid: 99,
        name: 'pwsh.exe',
        command: 'pwsh.exe',
        creationTimeMs: BASH_CREATED_MS
      },
      {
        pid: nestedBashPid,
        ppid: pwshPid,
        name: 'bash.exe',
        command: 'bash.exe -c claude',
        creationTimeMs: BASH_CREATED_MS + 100
      },
      {
        pid: envPid,
        ppid: deadStubPid,
        name: 'env.exe',
        command: 'env.exe claude',
        creationTimeMs: BASH_CREATED_MS + 200
      },
      {
        pid: claudePid,
        ppid: envPid,
        name: 'claude.exe',
        command: 'claude.exe',
        creationTimeMs: BASH_CREATED_MS + 250
      }
    ]
    // PowerShell's per-PTY job allows breakaway, so MSYS children can leave jobProcessIds while keeping the console.
    const jobProcessIds = new Set([pwshPid, nestedBashPid])
    const readConsole = vi.fn(async () => new Set(host.rows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(pwshPid, 'pwsh.exe', {
        fresh: true,
        jobProcessIds,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({
      available: true,
      processName: 'claude',
      processId: claudePid,
      processCreationTimeMs: BASH_CREATED_MS + 250
    })
    expect(readConsole).toHaveBeenCalledTimes(1)
  })

  it('prefers an attached MSYS orphan over a detached descendant in a single console read', async () => {
    const { rootPid, claudePid, claudeRows } = createGitBashPaneRows(nextPaneBasePid)
    const detachedCodexPid = rootPid + 500
    host.rows = [
      ...claudeRows,
      {
        pid: detachedCodexPid,
        ppid: rootPid + 1,
        name: 'codex.exe',
        command: 'codex.exe',
        creationTimeMs: BASH_CREATED_MS + 200
      }
    ]
    const readConsole = vi.fn(async () => new Set(claudeRows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({
      available: true,
      processName: 'claude',
      processId: claudePid,
      processCreationTimeMs: BASH_CREATED_MS + 550
    })
    expect(readConsole).toHaveBeenCalledTimes(1)
  })

  it('never credits an orphan started before the live pane root', async () => {
    const { rootPid, shellRows, claudePid, deadStubPid } = createGitBashPaneRows(nextPaneBasePid)
    host.rows = [
      ...shellRows,
      {
        pid: claudePid,
        ppid: deadStubPid,
        name: 'claude.exe',
        command: 'claude.exe',
        creationTimeMs: BASH_CREATED_MS - 1_000
      }
    ]
    const readConsole = vi.fn(async () => new Set(host.rows.map((row) => row.pid)))

    await expect(
      resolveWindowsAgentForegroundProcessWithAvailability(rootPid, 'bash.exe', {
        fresh: true,
        jobProcessIds: new Set(host.rows.map((row) => row.pid)),
        readWindowsConsoleAttachedProcessIds: readConsole
      })
    ).resolves.toEqual({ available: true, processName: null })
    expect(readConsole).not.toHaveBeenCalled()
  })
})
