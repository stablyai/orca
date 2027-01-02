import { expect, it } from 'vitest'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { resolveContinuationDestination } from './continuation-destination'

const request: AgentSessionContinuationRequest = {
  source: { sourceAgent: 'claude', capturedText: 'Work in progress.' },
  worktreeId: 'wt-1',
  workspacePath: '/tmp/wt-1',
  launchSource: 'sidebar'
}

function selectionFor(
  calls: (string | null | undefined)[],
  agent: string | null,
  _surface?: AgentLaunchSurface
): { ready: boolean; cli: boolean; choice?: AgentLaunchChoice } {
  calls.push(agent)
  return {
    ready: agent !== null,
    cli: false,
    ...(agent ? { choice: { agent, route: 'structured-native-chat' } } : {})
  }
}

it('builds the launch choice for an explicitly picked built-in agent', () => {
  const calls: (string | null | undefined)[] = []
  const result = resolveContinuationDestination({
    rows: [],
    pick: { request, agent: 'codex', surface: 'chat' },
    request,
    pickable: ['claude', 'codex'],
    detectedIds: ['claude'],
    defaultAgent: 'claude',
    selectionFor: (agent, surface) => selectionFor(calls, agent, surface),
    onPick: () => {}
  })
  expect(result.agent).toBe('codex')
  expect(result.selection.choice?.agent).toBe('codex')
  expect(calls).toEqual(['codex'])
})

it('keeps an explicit built-in pick launchable when no fallback agent is available', () => {
  const calls: (string | null | undefined)[] = []
  const result = resolveContinuationDestination({
    rows: [],
    pick: { request, agent: 'codex', surface: 'chat' },
    request,
    pickable: ['codex'],
    detectedIds: [],
    defaultAgent: null,
    selectionFor: (agent, surface) => selectionFor(calls, agent, surface),
    onPick: () => {}
  })
  expect(result.agent).toBe('codex')
  expect(result.selection.choice).toEqual({ agent: 'codex', route: 'structured-native-chat' })
  expect(calls).toEqual(['codex'])
})
