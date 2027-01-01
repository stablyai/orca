import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { hasActiveTerminalProcess } from '../../../power/terminal-process-awake-monitor'
import {
  inspectProcessOptions,
  type InspectProcessRequest
} from '../../protocol/daemon-foreground-process-protocol'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonPtyProcessInspection } from '../../providers/adapter/daemon-pty-process-inspection'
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

vi.mock(
  '#shared/process-observation/tables/process-table-snapshot-reader',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStrictProcessTableSnapshotWithAge: () => strictTable.mock(),
    peekStrictProcessTableSnapshot: () => null
  })
)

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
