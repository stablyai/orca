import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: async () => 'unverifiable'
}))

const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pane-agent-process-'))
const server = new AgentHookServer()
afterEach(() => {
  server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

it("never names a stopped agent's process for a newer live agent that named none", async () => {
  await server.start({ env: 'production', userDataPath })
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true
  })
  const stopped = { pid: 4001, platform: process.platform, startTime: 'birth-4001' }
  const start = (session: string, agentProcess?: string) =>
    postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'SessionStart', session_id: session, source: 'startup' },
        agentProcess ? { agentProcess } : {}
      )
    )
  await start('session-a', JSON.stringify(stopped))
  // Ctrl+Z: the mark's probe cannot prove it gone, so its process is kept.
  server.retireProcessAuthority(PANE, { confirmedExit: true })
  await new Promise((resolve) => setImmediate(resolve))
  expect(server.readPaneAgentProcess(PANE)).toEqual(stopped)
  await start('session-b')
  expect(server.readPaneAgentProcess(PANE)).toBeNull()
})
