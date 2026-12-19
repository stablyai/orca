import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { readHostLinuxPidNamespace } from '../../../../../shared/agent-status/process/linux-pid-namespace'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

describe('Linux PID namespace agent presence', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-pid-ns-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const post = (payload: Record<string, unknown>, agentProcess: Record<string, unknown>) =>
    postHookEvent(server, buildBody(payload, { agentProcess: JSON.stringify(agentProcess) }))

  it.skipIf(process.platform !== 'linux')(
    'keeps a foreign-namespace agent alive instead of marking it ended, and still retires it when the shell returns',
    async () => {
      const hostNs = readHostLinuxPidNamespace()
      expect(hostNs).toMatch(/^pid:\[\d+\]$/)
      const foreignNs = hostNs === 'pid:[1]' ? 'pid:[2]' : 'pid:[1]'
      const sandboxedProcess = {
        pid: 2,
        platform: 'linux',
        startTime: '00000000-0000-0000-0000-000000000000:10',
        pidNamespace: foreignNs
      }

      await post(
        { hook_event_name: 'UserPromptSubmit', session_id: 'sandbox-session', prompt: 'run tests' },
        sandboxedProcess
      )

      expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      expect(await server.checkAgentPresence(PANE)).toBeNull()
      expect(await server.agentAcceptsInput(PANE)).toBe(true)

      // Subsequent hooks from the same sandboxed agent continue to update pane state.
      await post(
        { hook_event_name: 'Stop', session_id: 'sandbox-session', last_assistant_message: 'done' },
        sandboxedProcess
      )
      expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('done')
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

      // When the sandboxed agent exits and the pane shell returns alone, shell-alone proof retires it.
      server.setTerminalPaneLifecycle({
        ownsProcess: () => false,
        isStopping: () => false,
        isReversibleStop: () => false,
        isPlaced: () => true,
        confirmShellAlone: () => Promise.resolve(true)
      })
      server.retireProcessAuthority(PANE, { confirmedExit: true })
      await server.settleExitProofForSleep(PANE)
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'still probes and marks exited when a same-namespace process is gone',
    async () => {
      const hostNs = readHostLinuxPidNamespace()
      expect(hostNs).toMatch(/^pid:\[\d+\]$/)
      const deadHostProcess = {
        pid: 2 ** 22 + 1,
        platform: 'linux',
        startTime: '00000000-0000-0000-0000-000000000000:10',
        pidNamespace: hostNs
      }

      await post(
        { hook_event_name: 'UserPromptSubmit', session_id: 'host-session', prompt: 'run tests' },
        deadHostProcess
      )

      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(await server.checkAgentPresence(PANE)).toBe('exited')
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    }
  )
})
