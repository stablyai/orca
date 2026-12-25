import { expect, it } from 'vitest'
import { agentChildWorkStopTargets } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { structuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import { queuedSwitchCommands } from './queued-switch-commands'

function command(id: string): AgentChildWorkView {
  return {
    id,
    providerId: id,
    description: 'pnpm dev',
    kind: 'command',
    state: 'working',
    membership: 'live',
    firstObservedAt: 1,
    observedAt: 1,
    stoppable: true,
    invocation: { invocationId: id, generation: 1 }
  }
}

it('never broadens a queued switch stop to ambiguous, unlisted or non-command work', () => {
  const view = (...children: AgentChildWorkView[]) =>
    structuredSessionBackgroundTasksView(
      { state: 'monitoring', supportsTaskStop: true, children },
      null
    )
  const server = command('web')
  const api = command('api')
  const tasks = view(server, api)
  expect(queuedSwitchCommands(tasks)?.map((row) => row.providerId)).toEqual(['web', 'api'])
  expect(queuedSwitchCommands({ ...tasks, incomplete: true })).toBeNull()
  expect(queuedSwitchCommands({ ...tasks, supportsStop: false })).toBeNull()
  expect(queuedSwitchCommands({ ...tasks, isMonitoring: false })).toBeNull()
  expect(queuedSwitchCommands(view(server, { ...api, providerId: 'web' }))).toBeNull()
  expect(queuedSwitchCommands(view(server, { ...api, kind: 'agent' }))).toBeNull()
  expect(queuedSwitchCommands(view(server, { ...api, stoppable: false }))).toBeNull()
  expect(queuedSwitchCommands(view(server, { ...api, parentChildWorkId: 'agent' }))).toBeNull()
})

it('does not retarget a reviewed stop when the host sees a replacement before the client', () => {
  const original = command('web')
  const reviewed = { childWorkId: original.id, invocation: original.invocation, runtimeFence: 1 }
  const replacement = { ...original, invocation: { invocationId: 'web', generation: 2 } }
  expect(agentChildWorkStopTargets([replacement], 'web', reviewed)).toEqual([])
  expect(agentChildWorkStopTargets([{ ...original, id: 'other' }], 'web', reviewed)).toEqual([])
  expect(agentChildWorkStopTargets([original, replacement], 'web', reviewed)).toEqual([])
  expect(agentChildWorkStopTargets([original], 'web', reviewed)).toEqual([original])
  expect(agentChildWorkStopTargets([replacement], 'web')).toEqual([replacement])
})
