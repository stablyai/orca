import { describe, expect, it } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import {
  LiveAlertsHostPoller,
  POLL_STALL_MS,
  STALE_AFTER_MS,
  type HostPollerClient
} from './live-alerts-host-poller'

// The poller only hands this back to fetchRows, which the harness owns; no member is read.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double for an opaque handle; the poller never reads a member of RpcClient in this file.
const CLIENT = {} as unknown as RpcClient
const CLIENTS: HostPollerClient[] = [{ hostId: 'host-1', client: CLIENT }]
const CONNECTED = () => true
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller treats rows as opaque values it only stores and reports; the test asserts freshness, never a row field.
const ROWS = [{ worktreeId: 'wt-1' }] as unknown as readonly Worktree[]

/**
 * A poller whose first read answers and whose later reads never settle, standing in for a host
 * that keeps answering other traffic but stops answering catalog requests.
 */
function harness() {
  let now = 1_000_000
  let reads = 0
  let settleFirst: ((rows: readonly Worktree[]) => void) | null = null
  const poller = new LiveAlertsHostPoller({
    fetchRows: () => {
      reads += 1
      if (reads === 1) {
        return new Promise((resolve) => {
          settleFirst = resolve
        })
      }
      return new Promise(() => {})
    },
    now: () => now,
    onUpdate: () => {}
  })
  return {
    poller,
    settleFirst: (rows: readonly Worktree[]) => settleFirst?.(rows),
    advance: (ms: number) => {
      now += ms
    },
    freshness: () => poller.snapshots()[0]?.freshness,
    reads: () => reads
  }
}

describe('LiveAlertsHostPoller', () => {
  it('marks rows stale, not pending, once a stalled read is abandoned', async () => {
    const h = harness()
    h.poller.poll(CLIENTS, CONNECTED, 3_000)
    h.settleFirst(ROWS)
    await Promise.resolve()
    expect(h.freshness()).toBe('fresh')

    // Time passes with the host answering nothing; the replacement read is in flight.
    h.advance(STALE_AFTER_MS + 3_000)
    h.poller.poll(CLIENTS, CONNECTED, 3_000)
    expect(h.freshness()).toBe('pending')

    // The stalled read is abandoned for a new one. The host answered nothing, so its rows are
    // stale, not pending: otherwise the session would treat them as current forever.
    h.advance(POLL_STALL_MS)
    h.poller.poll(CLIENTS, CONNECTED, 3_000)
    expect(h.reads()).toBe(3)
    expect(h.freshness()).toBe('stale')
  })
})
