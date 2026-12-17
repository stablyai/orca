import { expect, it, vi } from 'vitest'
import { registerBoundPty } from '../terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'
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

it('publishes the same permission edge as the PTY projection even when detection runs later', async () => {
  const at = 1_700_000_000_000
  // The detector captures its clock at construction. PTY observation happens one tick earlier.
  vi.useFakeTimers({ now: at + 1, toFake: ['Date'] })
  const { runtime } = setupLayoutOwnerRuntime()
  const ptyId = 'pty-permission'
  const tabId = '11111111-1111-4111-8111-111111111111'
  const leafId = '22222222-2222-4222-8222-222222222222'
  const events: RuntimeClientEvent[] = []
  const stop = runtime.onClientEvent((event) => {
    if (event.type === 'terminalAgentAttention') {
      events.push(event)
    }
  })
  const observed = vi.spyOn(Date, 'now').mockReturnValue(at)
  try {
    runtime.attachWindow(1)
    registerBoundPty(runtime, ptyId, WORKTREE_ID, null, { tabId, leafId })
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    runtime.onPtyData(ptyId, '\x1b]0;⠂ Claude Code\x07', 1)
    runtime.onPtyData(ptyId, '\x1b]0;Claude Code - action required\x07', 2)
    const { tabs } = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    expect(tabs[0]).toMatchObject({ agentStatus: { state: 'blocked', stateStartedAt: at } })
    expect(events).toEqual([
      {
        type: 'terminalAgentAttention',
        worktreeId: WORKTREE_ID,
        edge: { paneKey: `${tabId}:${leafId}`, phase: 'needs-you', at }
      }
    ])
  } finally {
    observed.mockRestore()
    vi.useRealTimers()
    stop()
    await runtime.onPtyExit(ptyId, 0)
  }
})
