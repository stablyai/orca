import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { structuredAgentSessionOptionStamp } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { renamedStructuredStatusSummary } from '../observations/structured-agent-session-status-summary'
import {
  noteStructuredAgentSessionRuntimeOptions,
  structuredAgentSessionRuntimeInteractionMode
} from './structured-agent-session-ran-options'

it('moves the option stamp when the agent switches its own mode, so the picker re-reads', () => {
  const child = { generation: 'g1', fence: 1, phase: 'ready' as const }
  const stampOf = () =>
    structuredAgentSessionOptionStamp({
      reportedInteractionMode: structuredAgentSessionRuntimeInteractionMode(child)
    })

  noteStructuredAgentSessionRuntimeOptions(child, { confirmed: [], interactionMode: 'default' })
  const build = stampOf()
  noteStructuredAgentSessionRuntimeOptions(child, { confirmed: [], interactionMode: 'goal' })
  const goal = stampOf()
  noteStructuredAgentSessionRuntimeOptions(child, { confirmed: [], interactionMode: 'goal' })

  expect(goal).not.toBe(build)
  expect(stampOf()).toBe(goal)
  expect(structuredAgentSessionRuntimeInteractionMode(child)).toBe('goal')
})

it('forgets the reported mode once the agent no longer lists the one it runs', () => {
  const child = { generation: 'g1', fence: 1, phase: 'ready' as const }
  noteStructuredAgentSessionRuntimeOptions(child, { confirmed: [], interactionMode: 'goal' })
  noteStructuredAgentSessionRuntimeOptions(child, { confirmed: [] })
  expect(structuredAgentSessionRuntimeInteractionMode(child)).toBeUndefined()
})

it('moves the option stamp when another client saves one of the agent modes', () => {
  const recordWith = (interactionMode: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fold reads only the record's options
    ({ options: { interactionMode } }) as unknown as AgentSessionConversationView
  const saved = (previous: AgentSessionStatusSummary, mode: string) =>
    renamedStructuredStatusSummary(previous, { getConversation: () => recordWith(mode) }, 's')
  const before: AgentSessionStatusSummary = {
    sessionId: 's',
    workspaceId: 'w',
    agent: 'opencode',
    status: 'idle',
    latestPrompt: '',
    updatedAt: 1
  }

  const goal = saved(before, 'goal')!
  const review = saved(goal, 'review')!
  const plan = saved(review, 'plan')!

  expect([goal, review, plan].map((summary) => summary.agentInteractionMode)).toEqual([
    'goal',
    'review',
    undefined
  ])
  expect(plan.interactionMode).toBe('plan')
  expect(new Set([goal, review, plan].map(structuredAgentSessionOptionStamp)).size).toBe(3)
  expect(saved(plan, 'plan')).toBeNull()
})

it('keeps the stamps of a saved and a running agent mode apart whatever their ids hold', () => {
  expect(
    structuredAgentSessionOptionStamp({
      agentInteractionMode: 'goal|review',
      reportedInteractionMode: 'build'
    })
  ).not.toBe(
    structuredAgentSessionOptionStamp({
      agentInteractionMode: 'goal',
      reportedInteractionMode: 'review|build'
    })
  )
})
