import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_ANTIGRAVITY_DISCOVERED_EFFORT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { RuntimeClient } from '../runtime/client'
import { callAgentLaunch, readCliAgentLaunch } from './agent-launch-request'

const BASE_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY
]

function stubClient() {
  const call = vi.fn(async () => ({
    id: 'rpc-1',
    ok: true as const,
    result: {
      outcome: { kind: 'terminal' as const, handle: 'term-1' },
      worktreeId: 'wt-1',
      receipt: {
        mode: 'terminal' as const,
        preferred: 'terminal' as const,
        reason: 'user_default' as const,
        detail: 'terminal'
      }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch invokes only client.call on this stub.
  return { call, client: { call } as unknown as RuntimeClient }
}

describe('CLI Antigravity discovered effort launch', () => {
  it('defers discovered Antigravity efforts to the host while rejecting invalid spellings', () => {
    expect(
      readCliAgentLaunch(
        new Map<string, string | boolean>([
          ['model', 'gemini-4-neon'],
          ['effort', 'xhigh']
        ]),
        'antigravity',
        { createsWorktree: false }
      )
    ).toEqual({
      agent: 'antigravity',
      sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
    })

    expect(() =>
      readCliAgentLaunch(
        new Map<string, string | boolean>([
          ['model', 'gemini-4-neon'],
          ['effort', 'turbo']
        ]),
        'antigravity',
        { createsWorktree: false }
      )
    ).toThrow('Agent antigravity model gemini-4-neon does not support effort turbo.')
  })

  it('gates discovered Antigravity efforts on the host capability', async () => {
    const { call, client } = stubClient()
    const target = { target: { kind: 'existing' as const, worktree: 'id:wt-1' } }

    await expect(
      callAgentLaunch(
        client,
        { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        target,
        BASE_CAPABILITIES
      )
    ).rejects.toThrow('This Orca host cannot verify or launch Antigravity with effort xhigh.')
    expect(call).not.toHaveBeenCalled()

    const staticLaunch = await callAgentLaunch(
      client,
      { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'high' } },
      target,
      BASE_CAPABILITIES
    )
    expect(staticLaunch.result.outcome.handle).toBe('term-1')

    const xhighLaunch = await callAgentLaunch(
      client,
      { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
      target,
      [...BASE_CAPABILITIES, AGENT_LAUNCH_ANTIGRAVITY_DISCOVERED_EFFORT_RUNTIME_CAPABILITY]
    )
    expect(xhighLaunch.result.outcome.handle).toBe('term-1')
    expect(call).toHaveBeenLastCalledWith(
      'agent.launch',
      expect.objectContaining({
        agent: 'antigravity',
        sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
      }),
      undefined
    )
  })
})
