import { expect, it } from 'vitest'
import {
  isContinuationAgentPickable,
  resolveContinuationSelectionSurface
} from './agent-session-continuation-selection'
import type { NewTabAgentMenuRow } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'

const rows: NewTabAgentMenuRow[] = [
  { kind: 'chat', agent: 'dsh' },
  { kind: 'cli', agent: 'pi' },
  { kind: 'chat-unavailable', agent: 'grok', reason: 'too-old' },
  { kind: 'chat', agent: 'cline', setup: true }
]

it('picks a chat-only DSH by its ready chat row even when inventory did not offer it', () => {
  expect(isContinuationAgentPickable('dsh', ['pi'], rows)).toBe(true)
  expect(isContinuationAgentPickable('pi', ['pi'], rows)).toBe(true)
  expect(isContinuationAgentPickable('grok', ['grok'], rows)).toBe(false)
  expect(isContinuationAgentPickable('cline', [], rows)).toBe(false)
  // An offered setup chat (installable program, host said yes) stays pickable as on main.
  expect(isContinuationAgentPickable('cline', ['cline'], rows)).toBe(true)
  expect(isContinuationAgentPickable('claude', ['claude'], rows)).toBe(false)
})

it('synthesizes Chat only for an explicitly picked chat-only agent, never for a preselected one', () => {
  const base = { detectedIds: ['claude', 'pi'] as const, rows }
  // Preselected (source/default) DSH keeps its Terminal preference: no surface override.
  expect(
    resolveContinuationSelectionSurface({ ...base, agent: 'dsh', explicitlyPicked: false })
  ).toBeUndefined()
  // An explicit pick of the chat-only agent chooses its only surface.
  expect(
    resolveContinuationSelectionSurface({ ...base, agent: 'dsh', explicitlyPicked: true })
  ).toBe('chat')
  // An explicit Terminal pick still wins over the chat-only row.
  expect(
    resolveContinuationSelectionSurface({
      ...base,
      agent: 'dsh',
      explicitlyPicked: true,
      pickedSurface: 'terminal'
    })
  ).toBe('terminal')
  // A detected CLI needs no synthesis, and a setup chat is not synthesized either.
  expect(
    resolveContinuationSelectionSurface({ ...base, agent: 'pi', explicitlyPicked: true })
  ).toBeUndefined()
  expect(
    resolveContinuationSelectionSurface({ ...base, agent: 'cline', explicitlyPicked: true })
  ).toBeUndefined()
  expect(
    resolveContinuationSelectionSurface({ ...base, agent: null, explicitlyPicked: true })
  ).toBeUndefined()
})
