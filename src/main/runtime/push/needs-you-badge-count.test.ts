import { describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import {
  countNeedsYouForBadge,
  subscribeNeedsYouBadgeChanges,
  type NeedsYouBadgeSource
} from './needs-you-badge-count'

const NOW = 1_700_000_000_000

function statusRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab-1:leaf-1',
    state: 'waiting',
    prompt: '',
    connectionId: null,
    receivedAt: NOW - 5_000,
    stateStartedAt: NOW - 5_000,
    ...overrides
  }
}

describe('countNeedsYouForBadge', () => {
  it('counts fresh local/SSH waiting and blocked agents, bot needs-you items, and access requests', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        // Counted: fresh local waiting
        statusRow({ paneKey: 'tab-1:a', state: 'waiting', receivedAt: NOW - 10_000 }),
        // Counted: fresh SSH blocked
        statusRow({ paneKey: 'tab-2:b', state: 'blocked', connectionId: 'ssh-conn-1' }),
        // Counted: host-owned structured chat waiting even when old
        statusRow({
          paneKey: 'tab-3:c',
          state: 'waiting',
          structuredHost: 'owned',
          receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS * 2
        }),
        // Excluded: done and working
        statusRow({ paneKey: 'tab-4:d', state: 'done' }),
        statusRow({ paneKey: 'tab-5:e', state: 'working' }),
        // Excluded: stale non-host-owned waiting
        statusRow({
          paneKey: 'tab-6:f',
          state: 'waiting',
          receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1
        }),
        // Excluded: restored unconfirmed
        statusRow({ paneKey: 'tab-7:g', state: 'waiting', restoredUnconfirmed: true }),
        // Excluded: providerSessionOnly placeholder
        statusRow({ paneKey: 'tab-8:h', state: 'waiting', providerSessionOnly: true }),
        // Excluded: paired remote runtime (counts its own share)
        statusRow({
          paneKey: 'tab-9:i',
          state: 'waiting',
          connectionId: 'runtime:env-1'
        })
      ],
      botItems: {
        needsYouCounts: async () => ({
          counts: { 'bot-a': 2, 'bot-b': 1 },
          othersLast: {},
          at: NOW,
          staleInMs: 60_000
        })
      },
      botAccessWatch: {
        list: async () => ({ ok: true, value: [{ requestId: 'req-1' }] })
      }
    }

    const result = await countNeedsYouForBadge(source, () => NOW)
    // 3 live agents + 3 bot items + 1 access request
    expect(result.count).toBe(7)
    expect(result.nextExpiryMs).toBe(60_000)
  })

  it('uses the newest row per pane so a newer done state clears an older waiting state', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        statusRow({ paneKey: 'tab-1:a', state: 'waiting', receivedAt: NOW - 20_000 }),
        statusRow({ paneKey: 'tab-1:a', state: 'done', receivedAt: NOW - 1_000 })
      ]
    }

    const result = await countNeedsYouForBadge(source, () => NOW)
    expect(result.count).toBe(0)
    expect(result.nextExpiryMs).toBeUndefined()
  })

  it('tracks the earliest agent freshness expiry when no bot item expires sooner', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        statusRow({
          paneKey: 'tab-1:a',
          state: 'waiting',
          receivedAt: NOW - 10_000,
          evidenceObservedAt: NOW - 10_000
        })
      ]
    }

    const result = await countNeedsYouForBadge(source, () => NOW)
    expect(result.count).toBe(1)
    expect(result.nextExpiryMs).toBe(AGENT_STATUS_STALE_AFTER_MS - 10_000)
  })

  it('schedules another recount when an agent is exactly at its freshness cutoff', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [statusRow({ receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS })]
    }

    await expect(countNeedsYouForBadge(source, () => NOW)).resolves.toEqual({
      count: 1,
      nextExpiryMs: 1
    })
    await expect(countNeedsYouForBadge(source, () => NOW + 1)).resolves.toEqual({
      count: 0,
      unverifiedWaitingPanes: new Set(['tab-1:leaf-1'])
    })
  })

  it('records waiters that expire during source reads or have yet to be confirmed after restore', async () => {
    let now = NOW
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        statusRow({ receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS }),
        statusRow({ paneKey: 'restored', restoredUnconfirmed: true })
      ],
      botItems: {
        needsYouCounts: async (at) => {
          now += 1_000
          return { at, counts: {}, othersLast: {} }
        }
      }
    }

    await expect(countNeedsYouForBadge(source, () => now)).resolves.toEqual({
      count: 0,
      unverifiedWaitingPanes: new Set(['tab-1:leaf-1', 'restored'])
    })
  })
})

describe('subscribeNeedsYouBadgeChanges', () => {
  it('recounts a refreshed expired waiter while ignoring ordinary repeated observations', () => {
    let transitionListener: ((change: AgentPaneChange) => void) | null = null
    let clientEventListener: ((event: { type: string }) => void) | null = null
    const unsubTransitions = vi.fn()
    const unsubClientEvents = vi.fn()
    const onChange = vi.fn()

    const stop = subscribeNeedsYouBadgeChanges(
      {
        agentTransitions: {
          subscribe: (listener) => {
            transitionListener = listener
            return unsubTransitions
          }
        },
        onClientEvent: (listener) => {
          clientEventListener = listener
          return unsubClientEvents
        }
      },
      onChange,
      (paneKey) => paneKey === 'expired'
    )

    const observed = { kind: 'observed', phase: 'needs-you', at: NOW, workspace: null } as const
    transitionListener!({ ...observed, paneKey: 'fresh' })
    clientEventListener!({ type: 'worktreesChanged' })
    expect(onChange).not.toHaveBeenCalled()

    transitionListener!({ ...observed, paneKey: 'expired' })
    clientEventListener!({ type: 'botsChanged' })
    expect(onChange).toHaveBeenCalledTimes(2)

    stop()
    expect(unsubTransitions).toHaveBeenCalledTimes(1)
    expect(unsubClientEvents).toHaveBeenCalledTimes(1)
  })
})
