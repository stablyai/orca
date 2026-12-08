// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  layoutOwner,
  mocks,
  resetCreateMessageFixture,
  start,
  target
} from './structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from './structured-agent-session-launch'
import { StructuredAgentSessionCreateRefusalError } from './structured-agent-session-launch-errors'
import { structuredAgentSessionFocusOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  peekWebSessionFocusIntent,
  recordWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'

describe('held chat focus intent cleared on launch failure (H6)', () => {
  let restore: (() => void) | undefined

  beforeEach(() => {
    restore = resetCreateMessageFixture()
    resetWebSessionFocusIntentForTests()
    layoutOwner.isMain = true
  })

  afterEach(() => {
    resetWebSessionFocusIntentForTests()
    cleanupCreateMessageFixture(restore)
  })

  it('clears the held focus intent immediately when createAfter resolves to a refusal error', async () => {
    const owner = structuredAgentSessionFocusOwner(target)
    const launch = startStructuredAgentLaunch('workspace-1', 'claude', {
      requestId: 'req-create-after-refusal',
      executionHostId: 'local',
      createAfter: Promise.resolve(
        new StructuredAgentSessionCreateRefusalError('Refused by gate', 'agent_session_conflict')
      )
    })

    // Recorded synchronously when the launch intent was created.
    expect(peekWebSessionFocusIntent(owner, 'workspace-1')?.hostTabId).toBe(
      `agent-session:${launch.sessionId}`
    )

    await expect(launch.launchResult).rejects.toThrow('Refused by gate')
    await vi.waitFor(() => {
      expect(peekWebSessionFocusIntent(owner, 'workspace-1')).toBeNull()
    })
  })

  it('clears the held focus intent on definitive create refusal without clearing a newer session intent', async () => {
    const owner = structuredAgentSessionFocusOwner(target)
    mocks.call.mockResolvedValueOnce({
      ok: false,
      refusal: {
        code: 'structured_agent_session_unsupported',
        message: 'Unsupported agent'
      }
    })
    const launch = start()
    expect(peekWebSessionFocusIntent(owner, 'workspace-1')?.hostTabId).toBe(
      `agent-session:${launch.sessionId}`
    )

    await expect(launch.launchResult).rejects.toThrow('Unsupported agent')
    await vi.waitFor(() => {
      expect(peekWebSessionFocusIntent(owner, 'workspace-1')).toBeNull()
    })

    // A newer launch's intent must not be cleared by an older launch's refusal.
    let resolveGate!: (value: StructuredAgentSessionCreateRefusalError) => void
    const gate = new Promise<StructuredAgentSessionCreateRefusalError>((resolve) => {
      resolveGate = resolve
    })
    const failingLaunch = startStructuredAgentLaunch('workspace-1', 'claude', {
      requestId: 'req-late-refusal',
      executionHostId: 'local',
      createAfter: gate
    })
    recordWebSessionFocusIntent(owner, 'workspace-1', 'agent-session:newer-session')
    resolveGate(
      new StructuredAgentSessionCreateRefusalError('Late refusal', 'agent_session_conflict')
    )
    await expect(failingLaunch.launchResult).rejects.toThrow('Late refusal')
    expect(peekWebSessionFocusIntent(owner, 'workspace-1')?.hostTabId).toBe(
      'agent-session:newer-session'
    )
  })
})
