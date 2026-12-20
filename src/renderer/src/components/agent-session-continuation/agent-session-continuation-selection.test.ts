import { expect, it } from 'vitest'
import {
  chooseInitialContinuationAgent,
  isContinuationAgentPickable,
  isContinuationStartable,
  resolvePickSurface,
  resolveContinuationSelectionSurface
} from './agent-session-continuation-selection'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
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

it('keeps an explicit Chat pick of a chat-only agent after detection catches up', () => {
  // Re-activating the preselected DSH row stores no picker surface; freeze the synthesized Chat.
  const picked = resolvePickSurface('dsh', ['claude', 'pi'], rows)
  expect(picked).toBe('chat')
  expect(
    resolveContinuationSelectionSurface({
      agent: 'dsh',
      detectedIds: ['claude', 'pi', 'dsh'],
      rows,
      explicitlyPicked: true,
      pickedSurface: picked
    })
  ).toBe('chat')
  // An explicit picker or draft surface still wins, and a detected pick stays preference-driven.
  expect(resolvePickSurface('dsh', ['claude'], rows, 'terminal')).toBe('terminal')
  expect(resolvePickSurface('dsh', ['claude'], rows, undefined, 'terminal')).toBe('terminal')
  expect(resolvePickSurface('pi', ['pi'], rows)).toBeUndefined()
})

it('does not preselect an unconfirmed Terminal candidate ahead of a startable Chat agent', () => {
  // Failed inventory: DSH reports ready for Terminal, Pi ready for Chat; DSH precedes Pi.
  const candidates: Partial<
    Record<
      TuiAgent,
      { ready: boolean; choice?: { route: 'structured-native-chat' | 'terminal-tui' } }
    >
  > = {
    dsh: { ready: true, choice: { route: 'terminal-tui' } },
    pi: { ready: true, choice: { route: 'structured-native-chat' } }
  }
  const isStartable = (agent: TuiAgent) =>
    isContinuationStartable(candidates[agent] ?? { ready: false }, agent, null)
  expect(isStartable('dsh')).toBe(false)
  expect(isStartable('pi')).toBe(true)
  expect(
    chooseInitialContinuationAgent({
      availableAgents: ['dsh', 'pi'],
      automaticAgents: [],
      sourceAgent: 'dsh',
      defaultAgent: null,
      isStartable
    })
  ).toBe('pi')
  // A confirmed CLI still preselects its Terminal candidate, and readiness is still required.
  expect(
    isContinuationStartable({ ready: true, choice: { route: 'terminal-tui' } }, 'dsh', ['dsh'])
  ).toBe(true)
  expect(
    isContinuationStartable(
      { ready: false, choice: { route: 'structured-native-chat' } },
      'pi',
      null
    )
  ).toBe(false)
})

it('does not let an unstartable preselected agent displace a startable destination', () => {
  const available: TuiAgent[] = ['dsh', 'claude', 'pi']
  const startable = (agent: TuiAgent) => agent !== 'dsh'
  // Source DSH cannot start under its Terminal preference; detected Claude can.
  expect(
    chooseInitialContinuationAgent({
      availableAgents: available,
      automaticAgents: ['claude'],
      sourceAgent: 'dsh',
      defaultAgent: 'pi',
      isStartable: startable
    })
  ).toBe('pi')
  expect(
    chooseInitialContinuationAgent({
      availableAgents: available,
      automaticAgents: ['claude'],
      sourceAgent: 'dsh',
      defaultAgent: null,
      isStartable: startable
    })
  ).toBe('claude')
  // A startable source still wins, and with nothing startable the legacy pick is kept.
  expect(
    chooseInitialContinuationAgent({
      availableAgents: available,
      automaticAgents: ['claude'],
      sourceAgent: 'claude',
      defaultAgent: 'pi',
      isStartable: startable
    })
  ).toBe('claude')
  expect(
    chooseInitialContinuationAgent({
      availableAgents: available,
      automaticAgents: ['claude'],
      sourceAgent: 'dsh',
      defaultAgent: null,
      isStartable: () => false
    })
  ).toBe('dsh')
  expect(
    chooseInitialContinuationAgent({
      availableAgents: available,
      automaticAgents: ['claude'],
      sourceAgent: 'dsh',
      defaultAgent: null
    })
  ).toBe('dsh')
})
