// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CREATE_CONTINUED_FROM_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  cleanupCreateMessageFixture,
  created,
  mocks,
  resetCreateMessageFixture
} from './structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from './structured-agent-session-launch'

const SOURCE = testOrcaSessionId('cc1c4c55-1f7e-4c55-9d43-1b1a8c3c5501')

describe('agentSession.create continuedFrom capability gating', () => {
  let restore: (() => void) | undefined

  beforeEach(() => {
    restore = resetCreateMessageFixture()
  })
  afterEach(() => cleanupCreateMessageFixture(restore))

  it('sends continuedFrom when the host advertises agentSession.create.continued-from.v1', async () => {
    mocks.exactSupport.mockImplementation(
      async (_target, cap) => cap === AGENT_SESSION_CREATE_CONTINUED_FROM_RUNTIME_CAPABILITY
    )
    mocks.call.mockImplementation(async () => created())

    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: 'local',
      prompt: 'opening text',
      continuedFrom: { sessionId: SOURCE }
    })
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledOnce())
    const [, method, params] = mocks.call.mock.calls[0]!
    expect(method).toBe('agentSession.create')
    expect(params).toMatchObject({ continuedFrom: { sessionId: SOURCE } })
    await launch.launchResult
  })

  it('omits continuedFrom on an older host without agentSession.create.continued-from.v1', async () => {
    mocks.exactSupport.mockResolvedValue(false)
    mocks.call.mockImplementation(async () => created())

    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: 'local',
      prompt: 'opening text',
      continuedFrom: { sessionId: SOURCE }
    })
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledOnce())
    const [, method, params] = mocks.call.mock.calls[0]!
    expect(method).toBe('agentSession.create')
    expect(params).not.toHaveProperty('continuedFrom')
    await launch.launchResult
  })
})
