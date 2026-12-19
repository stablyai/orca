import { expect, it } from 'vitest'
import { structuredAgentSessionOptionStamp } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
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
