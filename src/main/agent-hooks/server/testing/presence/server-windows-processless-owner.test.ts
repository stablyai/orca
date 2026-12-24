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

  // Session equality can't tell the owner from a same-session subagent or a nested `claude -c`, whose
  // exit would then retire a live owner; such a pane keeps the shell and job checks instead.
  it('never takes a proved process into an owner recorded without one', async () => {
    // An older build's hook: same pane and session, no process.
    await post({ hook_event_name: 'UserPromptSubmit', session_id: 'session-a', prompt: 'task' })
    expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
    const process = { pid: 4242, platform: 'win32', startTime: '1704067200123' }
    for (const [payload, pid] of [
      [{ hook_event_name: 'PostToolUse', session_id: 'session-b', tool_name: 'Bash' }, 5151],
      [
        {
          hook_event_name: 'PostToolUse',
          session_id: 'session-a',
          agent_id: 'subagent-1',
          tool_name: 'Bash'
        },
        6262
      ],
      [{ hook_event_name: 'PostToolUse', session_id: 'session-a', tool_name: 'Bash' }, 4242],
      [
        { hook_event_name: 'SessionEnd', session_id: 'session-a', reason: 'prompt_input_exit' },
        4242
      ]
    ] as const) {
      await post(payload, JSON.stringify({ ...process, pid }))
      expect(ownsProcess()).toBe(false)
    }
    expect(await server.agentAcceptsInput(PANE)).toBe(true)
  })
})
