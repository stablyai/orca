import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: async () => 'exited'
}))

let cleanup: () => void = () => {}
afterEach(() => cleanup())

const agentProcess = { pid: 4001, platform: process.platform, startTime: 'birth-4001' }

// A local agent with no session keeps no row past its end: the end must still name its process, or the terminal
// takes it for an unidentified exit and clears a stopped job that never reported one.
it.each(['command mark', 'end hook'])(
  'names the ended local process after cleanup drops its row (%s)',
  async (proof) => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-marked-exit-'))
    const server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    cleanup = () => {
      server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
    const exits: unknown[] = []
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true,
      agentExited: (paneKey, process) => exits.push([paneKey, process])
    })
    const post = (hook_event_name: string) =>
      postHookEvent(
        server,
        buildBody(
          { hook_event_name, source: 'startup', prompt: 'task', reason: 'prompt_input_exit' },
          { agentProcess: JSON.stringify(agentProcess) }
        )
      )
    await post('SessionStart')
    await post('UserPromptSubmit')
    if (proof === 'command mark') {
      server.retireProcessAuthority(PANE, { confirmedExit: true })
    } else {
      await post('SessionEnd')
    }
    await vi.waitFor(() => expect(exits).toEqual([[PANE, agentProcess]]))
    expect(server.getStatusSnapshotForPane(PANE)).toEqual([])
  }
)
