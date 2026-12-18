import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_ANTIGRAVITY_DISCOVERED_EFFORT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { RuntimeClient } from '../runtime/client'
import { callAgentLaunch, readCliAgentLaunch } from './agent-launch-request'

describe('readCliAgentLaunch --prompt', () => {
  it.each(['', '   ', '\n\t'])('rejects a blank --prompt %j', (prompt) => {
    const flags = new Map<string, string | boolean>([['prompt', prompt]])
    expect(() => readCliAgentLaunch(flags, 'claude', { createsWorktree: false })).toThrow(
      expect.objectContaining({
        code: 'invalid_argument',
        message: '--prompt requires non-whitespace text'
      })
    )
  })
})

describe('Antigravity discovered efforts in CLI agent launch', () => {
  it('defers xhigh while refusing bogus spellings and missing --model', () => {
    const deferred = readCliAgentLaunch(
      new Map<string, string | boolean>([
        ['model', 'gemini-4-neon'],
        ['effort', 'xhigh']
      ]),
      'antigravity',
      { createsWorktree: false }
    )
    expect(deferred).toEqual({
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
    ).toThrow(expect.objectContaining({ code: 'invalid_argument' }))

    const flags = new Map<string, string | boolean>([['effort', 'xhigh']])
    expect(() => readCliAgentLaunch(flags, 'antigravity', { createsWorktree: false })).toThrow(
      expect.objectContaining({ code: 'invalid_argument', message: '--effort requires --model.' })
    )
  })

  it('refuses xhigh on older hosts lacking the capability while allowing high', async () => {
    const call = vi.fn(async () => ({
      ok: true,
      result: {
        outcome: { kind: 'terminal', handle: 'term-1' },
        worktreeId: 'wt-1',
        receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: 'ok' }
      }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch only invokes client.call on this stub.
    const client = { call } as unknown as RuntimeClient
    const olderCapabilities = [
      AGENT_LAUNCH_RUNTIME_CAPABILITY,
      AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY
    ]

    await expect(
      callAgentLaunch(
        client,
        { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        { target: { kind: 'existing', worktree: 'id:wt-1' } },
        olderCapabilities
      )
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(call).not.toHaveBeenCalled()

    await callAgentLaunch(
      client,
      { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'high' } },
      { target: { kind: 'existing', worktree: 'id:wt-1' } },
      olderCapabilities
    )
    expect(call).toHaveBeenCalledTimes(1)

    await callAgentLaunch(
      client,
      { agent: 'antigravity', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
      { target: { kind: 'existing', worktree: 'id:wt-1' } },
      [...olderCapabilities, AGENT_LAUNCH_ANTIGRAVITY_DISCOVERED_EFFORT_RUNTIME_CAPABILITY]
    )
    expect(call).toHaveBeenCalledTimes(2)
  })
})
