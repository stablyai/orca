import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../../windows/windows-process-table', () => ({
  // This host can check Windows identities, whatever addon the test machine has.
  isWindowsProcessStartTimeAvailable: () => true,
  readWindowsProcessCreationTime: () => 1
}))

describe('a Windows pane owner recorded before its hooks proved a process', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-windows-owner-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  // A recorded, not yet ended process: what exit and ownership checks probe instead of the shell.
  const ownsProcess = () => server.hasVerifiableAgentProcess(PANE)
  const post = (payload: Record<string, unknown>, agentProcess?: string) =>
    postHookEvent(server, buildBody(payload, agentProcess ? { agentProcess } : {}))

  it("takes its own session's proved process, whose exit then ends it", async () => {
    // An older build's hook: same pane and session, no process.
    await post({ hook_event_name: 'UserPromptSubmit', session_id: 'session-a', prompt: 'task' })
    expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
    expect(ownsProcess()).toBe(false)
    const process = { pid: 4242, platform: 'win32', startTime: '1704067200123' }
    const agentProcess = JSON.stringify(process)
    // A nested agent's session never takes the owner's slot.
    await post(
      { hook_event_name: 'PostToolUse', session_id: 'session-b', tool_name: 'Bash' },
      JSON.stringify({ ...process, pid: 5151 })
    )
    expect(ownsProcess()).toBe(false)
    // Nor does a subagent of the owner's own session.
    await post(
      {
        hook_event_name: 'PostToolUse',
        session_id: 'session-a',
        agent_id: 'subagent-1',
        tool_name: 'Bash'
      },
      JSON.stringify({ ...process, pid: 6262 })
    )
    expect(ownsProcess()).toBe(false)
    await post(
      { hook_event_name: 'PostToolUse', session_id: 'session-a', tool_name: 'Bash' },
      agentProcess
    )
    expect(ownsProcess()).toBe(true)
    await post(
      { hook_event_name: 'SessionEnd', session_id: 'session-a', reason: 'prompt_input_exit' },
      agentProcess
    )
    expect(ownsProcess()).toBe(false)
    expect(await server.agentAcceptsInput(PANE)).toBe(false)
  })

  it('ends it when its first proved hook is its own exit', async () => {
    await post({ hook_event_name: 'UserPromptSubmit', session_id: 'session-a', prompt: 'task' })
    const agentProcess = JSON.stringify({
      pid: 4242,
      platform: 'win32',
      startTime: '1704067200123'
    })
    await post(
      { hook_event_name: 'SessionEnd', session_id: 'session-a', reason: 'prompt_input_exit' },
      agentProcess
    )
    expect(await server.agentAcceptsInput(PANE)).toBe(false)
  })
})
