import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { SidebarClock } from '../sidebar-clock'
import {
  WorkspaceActivityFactsProducer,
  type AgentStatusStoreView
} from './workspace-activity-facts-producer'

const NOW = 2_000_000_000_000
const OLD = NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000
const WORKTREE = 'wt-1'
const PANE = makePaneKey('tab-1', '00000000-0000-4000-8000-000000000001')

function statusRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: PANE,
    worktreeId: WORKTREE,
    state: 'waiting',
    prompt: '',
    connectionId: null,
    receivedAt: OLD,
    stateStartedAt: OLD,
    ...overrides
  }
}

function storeFor(rows: AgentStatusIpcPayload[]): AgentStatusStoreView {
  return {
    getStatusSnapshot: () => rows,
    getStatusSnapshotForPane: (paneKey) => rows.filter((row) => row.paneKey === paneKey),
    subscribeStatusRowMutations: () => () => {},
    subscribeStatusFreshness: () => () => {}
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('WorkspaceActivityFactsProducer live-PTY waiting freshness', () => {
  it('keeps a waiting row in workspace activity while its PTY lives and drops it when it exits', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    let live = true
    const producer = new WorkspaceActivityFactsProducer({
      readSurfaces: () => ({ terminal: null, browser: false, structuredChat: false }),
      resolveTabWorktreeId: () => WORKTREE,
      clock: new SidebarClock(),
      paneHasLivePty: () => live
    })
    const detach = producer.attachAgentStatusStore(storeFor([statusRow()]))
    expect(producer.snapshot().facts[WORKTREE]?.agent).toBe('permission')

    live = false
    producer.refreshWorktreeAgents(WORKTREE)
    expect(producer.snapshot().facts[WORKTREE]).toBeUndefined()
    detach()
  })

  it('still ages out a waiting row without a live PTY', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const producer = new WorkspaceActivityFactsProducer({
      readSurfaces: () => ({ terminal: null, browser: false, structuredChat: false }),
      resolveTabWorktreeId: () => WORKTREE,
      clock: new SidebarClock(),
      paneHasLivePty: () => false
    })
    const detach = producer.attachAgentStatusStore(storeFor([statusRow()]))
    expect(producer.snapshot().facts[WORKTREE]).toBeUndefined()
    detach()
  })
})
