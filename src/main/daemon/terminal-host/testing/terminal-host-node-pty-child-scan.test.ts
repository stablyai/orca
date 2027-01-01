import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { WindowsProcessRow } from '../../../windows/windows-process-table'
import { hasActiveTerminalProcess } from '../../../power/terminal-process-awake-monitor'
import {
  inspectProcessOptions,
  type InspectProcessRequest
} from '../../protocol/daemon-foreground-process-protocol'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonPtyProcessInspection } from '../../providers/adapter/daemon-pty-process-inspection'
import { inspectSpawnFileWindowsChildProcesses } from '../../pty-subprocess/spawn-file-child-processes'
import { SessionLaunchNote } from '../../sessions/session-launch-note'
import {
  inspectTerminalHostProcess,
  type InspectableTerminalHostSession
} from '../terminal-host-process-inspection'

const ROOT_PID = 999_999_000
const SHELL_PID = 999_999_001
const CHILD_PID = 999_999_002
const GRANDCHILD_PID = 999_999_003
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
    getStrictProcessTableSnapshotWithAge: () => strictTable.mock(),
    peekStrictProcessTableSnapshot: () => null
  })
)

vi.mock('../../../providers/foreground/windows/pty-job-membership', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWindowsPtyJobProcessIdsAsync: () => windowsMocks.jobMembers()
}))

vi.mock('../../../windows/windows-pty-job', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ptyShellProcessId: () => windowsMocks.shellPid()
}))

vi.mock('../../../windows/windows-process-table', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWindowsProcessIdentityTable: () => windowsMocks.identityTable(),
  readWindowsProcessIdentityTableFresh: () => windowsMocks.identityTable(),
  readWindowsProcessTable: () => windowsMocks.commandTable(),
  readWindowsProcessTableFresh: () => windowsMocks.commandTable()
}))

function createStubWindowsPty(pid: number, processName: string): IPty {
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

function createNodePtyFallbackSession(
  overrides: Partial<InspectableTerminalHostSession> = {}
): InspectableTerminalHostSession {
  return {
    isAlive: true,
    incarnationId: 'incarnation-1',
    pid: SHELL_PID,
    processNameIsSpawnFile: false,
    shellIsRootChild: false,
    hasLiveForegroundGroupReader: false,
    hasRustPtyJob: false,
    wslDistro: null,
    shellPath: '/bin/zsh',
    outputChunks: 0,
    inputWrites: 0,
    lastActivityAt: 0,
    startupInputQueued: () => false,
    getForegroundProcess: () => 'zsh',
    confirmForegroundProcess: async () => 'zsh',
    settleForegroundRefresh: async () => {},
    inspectChildProcesses: () => 'unverifiable',
    readForegroundGroup: () => undefined,
    readForegroundGroupAsync: async () => undefined,
    observeForeground: async () => ({ verdict: 'unverifiable', reason: 'source_unavailable' }),
    launchNote: new SessionLaunchNote(),
    launchAgent: null,
    ...overrides
  }
}

describe('daemon node-pty fallback child-process scanning', () => {
  let platformDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    strictTable.mock.mockReset()
    windowsMocks.jobMembers.mockReset()
    windowsMocks.shellPid.mockReset()
    windowsMocks.identityTable.mockReset()
    windowsMocks.commandTable.mockReset()
  })

  afterEach(() => {
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  it('detects a background job under a foreground shell on macOS and Linux node-pty fallback when scanChildProcesses is true', async () => {
    const cases: { platform: NodeJS.Platform; shellPath: string; shellName: string }[] = [
      { platform: 'darwin', shellPath: '/bin/zsh', shellName: 'zsh' },
      { platform: 'linux', shellPath: '/bin/bash', shellName: 'bash' }
    ]

    for (const testCase of cases) {
      Object.defineProperty(process, 'platform', { configurable: true, value: testCase.platform })
      const session = createNodePtyFallbackSession({
        shellPath: testCase.shellPath,
        getForegroundProcess: () => testCase.shellName
      })
      const rows: ProcessTableRow[] = [
        {
          pid: SHELL_PID,
          ppid: 500,
          pgid: SHELL_PID,
          tpgid: SHELL_PID,
          tty: 'ttys001',
          stat: 'Ss+',
          command: `-${testCase.shellName}`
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
      strictTable.mock.mockResolvedValue({ rows, capturedAgeMs: 5 })

      const inspection = await inspectTerminalHostProcess({
        sessionId: 'pane-1',
        session,
        steadyState: true,
        scanChildProcesses: true,
        authorityGeneration: 'gen-1',
        nextObservationEpoch: () => 1
      })

      expect(inspection.foregroundProcess).toBe(testCase.shellName)
      expect(inspection.childProcessEvidence).toBe('children')
      expect(inspection.hasChildProcesses).toBe(true)
      expect(hasActiveTerminalProcess(inspection)).toBe(true)
    }
  })

  it('reports an idle shell with no children as idle on node-pty fallback when scanChildProcesses is true', async () => {
    const session = createNodePtyFallbackSession()
    const rows: ProcessTableRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        pgid: SHELL_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'Ss+',
        command: '-zsh'
      }
    ]
    strictTable.mock.mockResolvedValue({ rows, capturedAgeMs: 5 })

    const inspection = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 1
    })

    expect(inspection.foregroundProcess).toBe('zsh')
    expect(inspection.childProcessEvidence).toBe('no-children')
    expect(inspection.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(inspection)).toBe(false)
  })

  it('uses live shell identity after in-place exec replacement on node-pty fallback while keeping idle replaced shells inactive', async () => {
    const session = createNodePtyFallbackSession({
      shellPath: '/bin/zsh',
      getForegroundProcess: () => 'bash'
    })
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

    const active = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 1
    })

    expect(active.foregroundProcess).toBe('bash')
    expect(active.childProcessEvidence).toBe('children')
    expect(active.hasChildProcesses).toBe(true)
    expect(hasActiveTerminalProcess(active)).toBe(true)

    const replacedIdle: ProcessTableRow[] = [replacedWithChild[0]]
    strictTable.mock.mockResolvedValue({ rows: replacedIdle, capturedAgeMs: 5 })

    const idle = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 2
    })

    expect(idle.foregroundProcess).toBe('bash')
    expect(idle.childProcessEvidence).toBe('no-children')
    expect(idle.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(idle)).toBe(false)
  })

  it('uses live shell identity after exec replacement under a login wrapper when shellIsRootChild is true', async () => {
    const session = createNodePtyFallbackSession({
      pid: ROOT_PID,
      shellPath: '/bin/zsh',
      shellIsRootChild: true,
      getForegroundProcess: () => 'bash'
    })
    const wrappedWithChild: ProcessTableRow[] = [
      {
        pid: ROOT_PID,
        ppid: 500,
        pgid: ROOT_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'Ss',
        command: 'login -fp yao'
      },
      {
        pid: SHELL_PID,
        ppid: ROOT_PID,
        pgid: SHELL_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'S+',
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
    strictTable.mock.mockResolvedValue({ rows: wrappedWithChild, capturedAgeMs: 5 })

    const active = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 1
    })

    expect(active.foregroundProcess).toBe('bash')
    expect(active.childProcessEvidence).toBe('children')
    expect(active.hasChildProcesses).toBe(true)
    expect(hasActiveTerminalProcess(active)).toBe(true)

    strictTable.mock.mockResolvedValue({ rows: wrappedWithChild.slice(0, 2), capturedAgeMs: 5 })

    const idle = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 2
    })

    expect(idle.foregroundProcess).toBe('bash')
    expect(idle.childProcessEvidence).toBe('no-children')
    expect(idle.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(idle)).toBe(false)
  })

  it('treats idle interactive nested shell chains as idle when ignoreIdleNestedShells is true while keeping scripts, children, and conservative scans active', async () => {
    const nestedSession = createNodePtyFallbackSession({
      shellPath: '/bin/zsh',
      getForegroundProcess: () => 'bash'
    })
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

    // Keep-awake scan excludes idle interactive nested bash.
    const keepAwakeBash = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: nestedSession,
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 1
    })
    expect(keepAwakeBash.foregroundProcess).toBe('bash')
    expect(keepAwakeBash.childProcessEvidence).toBe('no-children')
    expect(keepAwakeBash.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(keepAwakeBash)).toBe(false)

    // Conservative non-keep-awake census still counts nested bash as a live child.
    const conservativeBash = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: nestedSession,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 2
    })
    expect(conservativeBash.childProcessEvidence).toBe('children')
    expect(conservativeBash.hasChildProcesses).toBe(true)

    // Deeper interactive nested chain: zsh -> bash -l -> fish at prompt.
    const deepSession = createNodePtyFallbackSession({
      shellPath: '/bin/zsh',
      getForegroundProcess: () => 'fish'
    })
    const deepIdleChain: ProcessTableRow[] = [
      {
        pid: SHELL_PID,
        ppid: 500,
        pgid: SHELL_PID,
        tpgid: GRANDCHILD_PID,
        tty: 'ttys001',
        stat: 'Ss',
        command: '-zsh'
      },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        pgid: CHILD_PID,
        tpgid: GRANDCHILD_PID,
        tty: 'ttys001',
        stat: 'S',
        command: 'bash -l'
      },
      {
        pid: GRANDCHILD_PID,
        ppid: CHILD_PID,
        pgid: GRANDCHILD_PID,
        tpgid: GRANDCHILD_PID,
        tty: 'ttys001',
        stat: 'S+',
        command: 'fish'
      }
    ]
    strictTable.mock.mockResolvedValue({ rows: deepIdleChain, capturedAgeMs: 5 })
    const keepAwakeDeep = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: deepSession,
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 3
    })
    expect(keepAwakeDeep.foregroundProcess).toBe('fish')
    expect(keepAwakeDeep.childProcessEvidence).toBe('no-children')
    expect(keepAwakeDeep.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(keepAwakeDeep)).toBe(false)

    // Builtin-only scripts, inline commands, and unreadable argv stay active even with zero grandchildren.
    for (const command of [
      'bash script.sh',
      "sh -c 'while true; do :; done'",
      'pwsh -File build.ps1',
      '(bash)'
    ]) {
      const scriptRows: ProcessTableRow[] = [
        idleNestedBash[0],
        {
          ...idleNestedBash[1],
          command
        }
      ]
      strictTable.mock.mockResolvedValue({ rows: scriptRows, capturedAgeMs: 5 })
      const scriptInspection = await inspectTerminalHostProcess({
        sessionId: 'pane-1',
        session: nestedSession,
        steadyState: true,
        scanChildProcesses: true,
        ignoreIdleNestedShells: true,
        authorityGeneration: 'gen-1',
        nextObservationEpoch: () => 4
      })
      expect(scriptInspection.childProcessEvidence).toBe('children')
      expect(scriptInspection.hasChildProcesses).toBe(true)
      expect(hasActiveTerminalProcess(scriptInspection)).toBe(true)
    }

    // Background subshell (`(while true; do :; done) &`) inherits shell argv but does not own tpgid -> stays active.
    const bgSubshellRows: ProcessTableRow[] = [
      { ...idleNestedBash[0], tpgid: SHELL_PID, stat: 'Ss+' },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        pgid: CHILD_PID,
        tpgid: SHELL_PID,
        tty: 'ttys001',
        stat: 'S',
        command: '-zsh'
      }
    ]
    strictTable.mock.mockResolvedValue({ rows: bgSubshellRows, capturedAgeMs: 5 })
    const bgSubshellInspection = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: createNodePtyFallbackSession({
        shellPath: '/bin/zsh',
        getForegroundProcess: () => 'zsh'
      }),
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 5
    })
    expect(bgSubshellInspection.childProcessEvidence).toBe('children')
    expect(bgSubshellInspection.hasChildProcesses).toBe(true)
    expect(hasActiveTerminalProcess(bgSubshellInspection)).toBe(true)

    // Interactive nested bash with a background child (`sleep 600 &`) stays active.
    const nestedWithBgChild: ProcessTableRow[] = [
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
    ]
    strictTable.mock.mockResolvedValue({ rows: nestedWithBgChild, capturedAgeMs: 5 })
    const activeNested = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: nestedSession,
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 5
    })
    expect(activeNested.childProcessEvidence).toBe('children')
    expect(activeNested.hasChildProcesses).toBe(true)
    expect(hasActiveTerminalProcess(activeNested)).toBe(true)

    // CPU-busy (R+) and uninterruptible (D+/U+) nested interactive shells stay active; sleeping (I+) stays idle.
    for (const busyStat of ['R+', 'D+', 'U+']) {
      strictTable.mock.mockResolvedValue({
        rows: [idleNestedBash[0], { ...idleNestedBash[1], stat: busyStat }],
        capturedAgeMs: 5
      })
      const busyNested = await inspectTerminalHostProcess({
        sessionId: 'pane-1',
        session: nestedSession,
        steadyState: true,
        scanChildProcesses: true,
        ignoreIdleNestedShells: true,
        authorityGeneration: 'gen-1',
        nextObservationEpoch: () => 6
      })
      expect(busyNested.childProcessEvidence).toBe('children')
      expect(busyNested.hasChildProcesses).toBe(true)
      expect(hasActiveTerminalProcess(busyNested)).toBe(true)
    }

    strictTable.mock.mockResolvedValue({
      rows: [idleNestedBash[0], { ...idleNestedBash[1], stat: 'I+' }],
      capturedAgeMs: 5
    })
    const idleMacSleeping = await inspectTerminalHostProcess({
      sessionId: 'pane-1',
      session: nestedSession,
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 7
    })
    expect(idleMacSleeping.childProcessEvidence).toBe('no-children')
    expect(idleMacSleeping.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(idleMacSleeping)).toBe(false)
  })

  it('excludes idle Windows nested shells and WSL panes only for keep-awake polls while leaving conservative scans active', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const pwshPath = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    const stubPty = createStubWindowsPty(SHELL_PID, 'cmd.exe')
    const createWindowsSession = (overrides: Partial<InspectableTerminalHostSession> = {}) =>
      createNodePtyFallbackSession({
        shellPath: pwshPath,
        getForegroundProcess: () => 'cmd.exe',
        confirmForegroundProcess: async () => 'cmd.exe',
        inspectChildProcesses: (
          fresh,
          ignoreDetached,
          jobMembershipOnly,
          afterMs,
          signal,
          ignoreIdleNestedShells
        ) =>
          inspectSpawnFileWindowsChildProcesses(stubPty, overrides.shellPath ?? pwshPath, {
            fresh,
            ignoreDetached,
            jobMembershipOnly,
            afterMs,
            signal,
            ignoreIdleNestedShells
          }),
        ...overrides
      })

    // 1. pwsh.exe -> idle interactive cmd.exe
    windowsMocks.shellPid.mockReturnValue(SHELL_PID)
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID, CHILD_PID]))
    const idleNestedRows = [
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
    windowsMocks.identityTable.mockResolvedValue(idleNestedRows)
    windowsMocks.commandTable.mockResolvedValue(idleNestedRows)

    const keepAwakeNested = await inspectTerminalHostProcess({
      sessionId: 'win-pane-1',
      session: createWindowsSession(),
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 1
    })
    expect(keepAwakeNested.childProcessEvidence).toBe('no-children')
    expect(keepAwakeNested.hasChildProcesses).toBe(false)
    expect(hasActiveTerminalProcess(keepAwakeNested)).toBe(false)

    // Conservative scan without ignoreIdleNestedShells still counts nested cmd.exe as children.
    const conservativeNested = await inspectTerminalHostProcess({
      sessionId: 'win-pane-1',
      session: createWindowsSession(),
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 2
    })
    expect(conservativeNested.childProcessEvidence).toBe('children')
    expect(conservativeNested.hasChildProcesses).toBe(true)

    // 2. Deeper chain: powershell.exe -> cmd.exe -> pwsh.exe -NoLogo
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID, CHILD_PID, GRANDCHILD_PID]))
    const deepNestedRows = [
      {
        pid: SHELL_PID,
        ppid: 500,
        name: 'powershell.exe',
        command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        creationTimeMs: 1_000
      },
      {
        pid: CHILD_PID,
        ppid: SHELL_PID,
        name: 'cmd.exe',
        command: 'C:\\Windows\\System32\\cmd.exe',
        creationTimeMs: 2_000
      },
      {
        pid: GRANDCHILD_PID,
        ppid: CHILD_PID,
        name: 'pwsh.exe',
        command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo',
        creationTimeMs: 3_000
      }
    ]
    windowsMocks.identityTable.mockResolvedValue(deepNestedRows)
    windowsMocks.commandTable.mockResolvedValue(deepNestedRows)
    const keepAwakeDeepWin = await inspectTerminalHostProcess({
      sessionId: 'win-pane-1',
      session: createWindowsSession({
        shellPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        getForegroundProcess: () => 'pwsh.exe'
      }),
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 3
    })
    expect(keepAwakeDeepWin.childProcessEvidence).toBe('no-children')
    expect(hasActiveTerminalProcess(keepAwakeDeepWin)).toBe(false)

    // 3. Scripted nested shells (cmd /c, pwsh -File), non-shell grandchild (node.exe), and unreadable command lines stay active.
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID, CHILD_PID]))
    const activeChildren: WindowsProcessRow[] = [
      { ...idleNestedRows[1], command: 'C:\\Windows\\System32\\cmd.exe /c build.bat' },
      {
        ...idleNestedRows[1],
        name: 'pwsh.exe',
        command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -File build.ps1'
      },
      { ...idleNestedRows[1], command: 'cmd.exe', commandLineUnavailable: true }
    ]
    for (const activeChild of activeChildren) {
      windowsMocks.identityTable.mockResolvedValue([idleNestedRows[0], activeChild])
      windowsMocks.commandTable.mockResolvedValue([idleNestedRows[0], activeChild])
      const activeWin = await inspectTerminalHostProcess({
        sessionId: 'win-pane-1',
        session: createWindowsSession(),
        steadyState: true,
        scanChildProcesses: true,
        ignoreIdleNestedShells: true,
        authorityGeneration: 'gen-1',
        nextObservationEpoch: () => 4
      })
      expect(activeWin.childProcessEvidence).toBe('children')
      expect(hasActiveTerminalProcess(activeWin)).toBe(true)
    }

    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID, CHILD_PID, GRANDCHILD_PID]))
    const nestedWithNode = [
      idleNestedRows[0],
      idleNestedRows[1],
      {
        pid: GRANDCHILD_PID,
        ppid: CHILD_PID,
        name: 'node.exe',
        command: 'node.exe server.js',
        creationTimeMs: 3_000
      }
    ]
    windowsMocks.identityTable.mockResolvedValue(nestedWithNode)
    windowsMocks.commandTable.mockResolvedValue(nestedWithNode)
    const activeWinNode = await inspectTerminalHostProcess({
      sessionId: 'win-pane-1',
      session: createWindowsSession(),
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 5
    })
    expect(activeWinNode.childProcessEvidence).toBe('children')
    expect(hasActiveTerminalProcess(activeWinNode)).toBe(true)

    // 4. Idle Windows WSL terminal: unverifiable/inactive for keep-awake, conservative children otherwise.
    windowsMocks.jobMembers.mockResolvedValue(new Set([SHELL_PID]))
    const wslRows = [
      {
        pid: SHELL_PID,
        ppid: 500,
        name: 'wsl.exe',
        command: 'C:\\Windows\\System32\\wsl.exe -d Ubuntu',
        creationTimeMs: 1_000
      }
    ]
    windowsMocks.identityTable.mockResolvedValue(wslRows)
    windowsMocks.commandTable.mockResolvedValue(wslRows)
    const wslSession = createWindowsSession({
      wslDistro: 'Ubuntu',
      shellPath: 'C:\\Windows\\System32\\wsl.exe',
      getForegroundProcess: () => 'wsl.exe',
      confirmForegroundProcess: async () => 'wsl.exe'
    })
    const keepAwakeWsl = await inspectTerminalHostProcess({
      sessionId: 'win-wsl-1',
      session: wslSession,
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 6
    })
    expect(keepAwakeWsl.childProcessEvidence).toBe('unverifiable')
    expect(hasActiveTerminalProcess(keepAwakeWsl)).toBe(false)

    const conservativeWsl = await inspectTerminalHostProcess({
      sessionId: 'win-wsl-1',
      session: wslSession,
      steadyState: true,
      scanChildProcesses: true,
      authorityGeneration: 'gen-1',
      nextObservationEpoch: () => 7
    })
    expect(conservativeWsl.childProcessEvidence).toBe('children')
    expect(conservativeWsl.hasChildProcesses).toBe(true)
  })

  it('forwards scanChildProcesses and ignoreIdleNestedShells across the daemon inspectProcess RPC payload and server option parser', async () => {
    let sentType: string | undefined
    let sentPayload: unknown
    const inspectionAdapter = new DaemonPtyProcessInspection({
      protocolVersion: PROTOCOL_VERSION,
      request: async (type: string, payload: unknown) => {
        sentType = type
        sentPayload = payload
        throw new Error('stop_after_capture')
      }
    })

    await expect(
      inspectionAdapter.inspectProcess('pane-1', {
        steadyState: true,
        scanChildProcesses: true,
        ignoreIdleNestedShells: true
      })
    ).rejects.toThrow('stop_after_capture')

    expect(sentType).toBe('inspectProcess')
    expect(sentPayload).toEqual({
      sessionId: 'pane-1',
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true
    })

    const requestPayload: InspectProcessRequest['payload'] = {
      sessionId: 'pane-1',
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true
    }
    expect(inspectProcessOptions(requestPayload)).toEqual({
      steadyState: true,
      scanChildProcesses: true,
      ignoreIdleNestedShells: true
    })
  })
})
