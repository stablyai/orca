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

  it('forwards scanChildProcesses across the daemon inspectProcess RPC payload and server option parser', async () => {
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
        scanChildProcesses: true
      })
    ).rejects.toThrow('stop_after_capture')

    expect(sentType).toBe('inspectProcess')
    expect(sentPayload).toEqual({
      sessionId: 'pane-1',
      steadyState: true,
      scanChildProcesses: true
    })

    const requestPayload: InspectProcessRequest['payload'] = {
      sessionId: 'pane-1',
      steadyState: true,
      scanChildProcesses: true
    }
    expect(inspectProcessOptions(requestPayload)).toEqual({
      steadyState: true,
      scanChildProcesses: true
    })
  })
})
