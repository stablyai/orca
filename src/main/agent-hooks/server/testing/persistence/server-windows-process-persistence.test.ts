import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import { readAgentProcessPresence } from '../../../../../shared/agent-status/process/agent-process-presence'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'
import { readSavedStatus } from './last-status.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../../windows/windows-process-table', () => ({
  // This host can check Windows identities, whatever addon the test machine has.
  isWindowsProcessStartTimeAvailable: () => true,
  readWindowsProcessCreationTime: () => 1
}))

describe('a saved Windows agent process', () => {
  let userDataPath: string
  let server: AgentHookServer

  beforeEach(async () => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-windows-process-save-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'test-pty' }))
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('is hidden from older readers and restored by this build', async () => {
    const process = { pid: 4242, platform: 'win32', startTime: '1704067200123' }
    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', session_id: 'session-a', prompt: 'task' },
        { agentProcess: JSON.stringify(process) }
      )
    )
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
    server.stop()
    const saved = JSON.parse(readSavedStatus(join(userDataPath, 'agent-hooks', 'last-status.json')))
      .entries[PANE].agentPresence
    // Older builds read `process` and can only answer unverifiable for a Windows one, which
    // would keep a dead owner from being retired by their shell checks.
    expect(readAgentProcessPresence(saved)).toEqual({
      agent: 'claude',
      session: 'session-a',
      sessionOwner: true
    })
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
  })
})
