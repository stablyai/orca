import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

// Claude's SessionEnd reason when a signal ends it, as a host power-off does to every agent
// seconds before the host itself goes (#9827); a user's /exit, Ctrl+C or Ctrl+D sends
// prompt_input_exit.
describe('a Claude SessionEnd a signal caused', () => {
  let server: AgentHookServer
  let userDataPath: string
  const retireSavedRecord = vi.fn(() => undefined)

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-signal-session-end-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    retireSavedRecord.mockClear()
    server.setTerminalPaneLifecycle({
      retireSavedRecord,
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const agentProcess = JSON.stringify({ pid: 4242, platform: 'linux', startTime: '100' })
  const post = (payload: Record<string, unknown>) =>
    postHookEvent(server, buildBody({ session_id: 'session-a', ...payload }, { agentProcess }))

  it('keeps the pane’s resume, unlike a user’s exit', async () => {
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'task' })
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)

    await post({ hook_event_name: 'SessionEnd', reason: 'other' })
    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

    await post({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })
    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
  })
})
