import { describe, expect, it } from 'vitest'
import {
  HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS,
  programStatusHookYieldEndsAt
} from './hook-precedence'
import type { EnrichedAgentHookEventPayload } from '../server-types'

function hookRow(
  agentType: string,
  state: 'working' | 'waiting' | 'done',
  receivedAt = 10_000
): EnrichedAgentHookEventPayload {
  return {
    paneKey: 'pane-1',
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt,
    observation: {
      origin: 'hook',
      observedAt: receivedAt,
      authorityId: 'auth-1',
      incarnation: 1,
      revision: 1
    },
    payload: { agentType, state, prompt: 'run command' }
  }
}

describe('programStatusHookYieldEndsAt', () => {
  it('yields immediately when Antigravity reports OSC 7501 waiting over a working PreToolUse hook', () => {
    expect(
      programStatusHookYieldEndsAt(hookRow('antigravity', 'working', 10_000), {
        agentType: 'antigravity',
        state: 'waiting',
        prompt: ''
      })
    ).toBeUndefined()
  })

  it('keeps the silence window for other agents and for Antigravity done reports', () => {
    expect(
      programStatusHookYieldEndsAt(hookRow('claude', 'working', 10_000), {
        agentType: 'claude',
        state: 'waiting',
        prompt: ''
      })
    ).toBe(10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
    expect(
      programStatusHookYieldEndsAt(hookRow('antigravity', 'working', 10_000), {
        agentType: 'antigravity',
        state: 'done',
        prompt: ''
      })
    ).toBe(10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
  })
})
