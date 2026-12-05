import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { readNewWorktreeRuntimeCapabilities } from './worktree-create-capability'

const status = vi.hoisted(() => {
  const state: { capabilities: string[] } = { capabilities: [] }
  return state
})

vi.mock('./mobile-workspace-create-operations', () => ({
  worktreeCreateCapabilityRead: {
    request: async () => null,
    interpret: () => ({ accepted: true, value: { capabilities: status.capabilities } })
  }
}))

async function structuredChat(capabilities: string[]): Promise<boolean | undefined> {
  status.capabilities = capabilities
  const read = await readNewWorktreeRuntimeCapabilities(createFakeRpcClient())
  return read?.structuredChat
}

describe('New workspace Chat or CLI pick', () => {
  it('is offered only when the create goes through agent.launch with setup-trust reports', async () => {
    const chat = STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
    const launch = AGENT_LAUNCH_RUNTIME_CAPABILITY
    const trust = AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
    expect(await structuredChat([chat, launch, trust])).toBe(true)
    // Without agent.launch, or with an approved setup pin it can't report, the create uses
    // worktree.create, which drops the pick.
    expect(await structuredChat([chat])).toBe(false)
    expect(await structuredChat([chat, launch])).toBe(false)
    expect(await structuredChat([launch, trust])).toBe(false)
  })
})
