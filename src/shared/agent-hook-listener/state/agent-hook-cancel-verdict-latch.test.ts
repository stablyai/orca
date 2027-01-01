import { expect, it } from 'vitest'
import { createHookListenerState } from '../listener-state'
import { normalizeHookPayload } from '../normalization/normalize-hook-payload'
import type { AgentHookSource } from '../transport/agent-hook-relay'
import { resolveCancelVerdictLatch } from './agent-hook-cancel-verdict-latch'

const ENV = { paneKey: 'tab-1:11111111-1111-4111-8111-111111111111', env: 'production' }
const T0 = 1_700_000_000_000
const MAIL = 'A message arrived from coordinator'
const CANCEL = {
  state: 'done' as const,
  interrupted: true,
  mainAgent: { state: 'done' as const, outcome: 'cancellation' as const, stateStartedAt: T0 }
}

function setup(source: AgentHookSource, event: string, payload: Record<string, unknown> = {}) {
  const state = createHookListenerState()
  const norm = (hook_event_name: string, body: Record<string, unknown> = {}) =>
    normalizeHookPayload(state, source, { ...ENV, hook_event_name, payload: body }, 'production')!
  const first = norm(event, payload)
  const prev = { ...first, receivedAt: T0, payload: { ...first.payload, ...CANCEL } }
  return {
    norm,
    decide: (next: ReturnType<typeof norm>) => resolveCancelVerdictLatch(prev, next, T0 + 3_000)
  }
}

it('releases the 15s cancel latch on provider new-turn hooks while holding mid-turn, child, and replayed hooks', () => {
  const pi = setup('pi', 'before_agent_start', { prompt: 'fix bug' })
  const nextTurn = pi.norm('before_agent_start', { prompt: MAIL })
  expect(nextTurn.hasExplicitPrompt).toBe(false)
  expect(pi.decide(nextTurn)).toEqual({ hold: false, event: nextTurn })
  expect(pi.decide(pi.norm('agent_start'))).toEqual({ hold: true })
  expect(pi.decide({ ...nextTurn, isReplay: true })).toEqual({ hold: true })

  const jcode = setup('jcode', 'turn_start')
  const unflushed = jcode.norm('turn_start')
  expect(unflushed.hasExplicitPrompt).toBe(false)
  expect(jcode.decide(unflushed)).toEqual({ hold: false, event: unflushed })

  const copilot = setup('copilot', 'userPromptSubmitted', { prompt: 'fix bug' })
  const child = copilot.norm('userPromptSubmitted', {
    prompt: MAIL,
    agentId: 'child-1',
    parentAgentId: 'lead'
  })
  expect(copilot.decide(child)).toEqual({ hold: true })

  const antigravity = setup('antigravity', 'PreInvocation')
  expect(antigravity.decide(antigravity.norm('PreInvocation'))).toEqual({ hold: true })

  const claude = setup('claude', 'UserPromptSubmit', { prompt: 'fix bug' })
  const legacy = { ...claude.norm('UserPromptSubmit', { prompt: MAIL }), source: undefined }
  expect(claude.decide(legacy)).toEqual({ hold: false, event: legacy })
})
