import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { StatusRowMutationListener } from '../../agent-hooks/server/server-types'
import { OrcaRuntimeService } from '../orca-runtime'
import { partialRuntimeStore } from './test-context/runtime-store-partial-fixture'

it('identifies the host pane and its segment or turn end independently of observation time', () => {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
  const worktreeId = 'repo::/work/wt'
  let row: AgentStatusIpcPayload = {
    paneKey,
    worktreeId,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: 100,
    stateStartedAt: 100
  }
  let publish: StatusRowMutationListener
  const detach = runtime.agentTransitions.attach({
    getStatusSnapshot: () => [row],
    getStatusSnapshotForPane: () => [row],
    subscribeStatusRowMutations: (listener) => {
      publish = listener
      return () => {}
    }
  })
  const events: RuntimeClientEvent[] = []
  const stop = runtime.onClientEvent((event) => {
    if (event.type === 'terminalAgentAttention') {
      events.push(event)
    }
  })
  row = { ...row, state: 'waiting', receivedAt: 250, stateStartedAt: 200 }
  publish!({ before: null, after: row })
  row = { ...row, state: 'done', receivedAt: 350, stateStartedAt: 300, turnEndedAt: 320 }
  publish!({ before: null, after: row })
  detach()
  stop()
  expect(events).toEqual([
    { type: 'terminalAgentAttention', worktreeId, edge: { paneKey, phase: 'needs-you', at: 200 } },
    { type: 'terminalAgentAttention', worktreeId, edge: { paneKey, phase: 'done', at: 320 } }
  ])
})
