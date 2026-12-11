import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../../../../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../pane-agent-identity'
import { buildBody, PANE } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

// A WSL or SSH pane's hooks reach the host through its relay, which normalizes them first.
describe('a relayed Claude pane’s end hook', () => {
  let server: AgentHookServer
  let userDataPath: string
  const retireSavedRecord = vi.fn(() => undefined)
  const relay = createHookListenerState()

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-relayed-quit-'))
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
    relayHook({ hook_event_name: 'UserPromptSubmit', prompt: 'task' })
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const agentProcess = JSON.stringify({ pid: 4242, platform: 'linux', startTime: '100' })
  function relayHook(fields: Record<string, unknown>, isReplay = false): void {
    const body = buildBody({ session_id: 'wsl-session', ...fields }, { agentProcess })
    const event = normalizeHookPayload(relay, 'claude', body, 'production')
    if (!event) {
      throw new Error(`no relayed event for ${String(fields.hook_event_name)}`)
    }
    server.ingestRemote(
      buildRelayHookEnvelope(event, 'claude', undefined, undefined, { isReplay }),
      'wsl:Ubuntu'
    )
  }

  it('retires the pane’s resume on the user’s quit', () => {
    relayHook({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })

    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
  })

  // A relay replays its cached rows on reconnect; a replayed quit is no news of a user's choice.
  it('does not retire it on a replayed quit', () => {
    relayHook({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }, true)

    expect(retireSavedRecord).not.toHaveBeenCalled()
  })

  it('keeps it when a signal ended the agent', () => {
    relayHook({ hook_event_name: 'SessionEnd', reason: 'other' })

    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  })
})
