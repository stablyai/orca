import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { unavailableSessionSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-unavailable-status'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { AI_VAULT_SERVICE_PROTOCOL_VERSION } from './session-scanner-service-protocol'

class FakeChild extends EventEmitter {
  readonly sent: unknown[] = []
  readonly stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
  killed = false

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message)
    callback?.(null)
    return true
  }

  kill(): boolean {
    this.killed = true
    return true
  }

  unref(): this {
    return this
  }
}

function settledStatus(): AiVaultSearchStatus {
  return {
    enabled: true,
    phase: 'current',
    filesIndexed: 12,
    filesDue: 0,
    filesFailed: 0,
    messagesIndexed: 48,
    degradedRoots: [],
    lastReconcileAt: 1_740_000_000_000,
    lastSweepCompletedAt: 1_740_000_000_000,
    sessionsByAgent: { claude: 12 },
    generation: 24
  }
}

function fakeProcess(child: FakeChild): ChildProcess {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-in implements the ChildProcess subset read by AiVaultScannerServiceClient.
  return child as unknown as ChildProcess
}

function initEpoch(child: FakeChild): number {
  const init = child.sent[0]
  if (typeof init !== 'object' || init === null || !('sessionSearch' in init)) {
    return 0
  }
  const search = init.sessionSearch
  return typeof search === 'object' &&
    search !== null &&
    'epoch' in search &&
    typeof search.epoch === 'number'
    ? search.epoch
    : 0
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AiVaultScannerServiceClient idle retirement policy', () => {
  it('retires after search settles, ignores stale epochs, serves cached status, and recovers after faults', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = new AiVaultScannerServiceClient({
      processFactory: () => {
        const child = new FakeChild()
        children.push(child)
        return fakeProcess(child)
      },
      init: () => ({
        sessionParseCache: null,
        sessionSearch: {
          databasePath: '/tmp/search.sqlite',
          roots: {},
          settings: { enabled: true, historyDays: null }
        }
      }),
      idleTimeoutMs: 500,
      backgroundReconcileMs: 2_000
    })

    try {
      client.updateSessionSearch({
        databasePath: '/tmp/search.sqlite',
        roots: {},
        settings: { enabled: true, historyDays: null }
      })
      expect(children).toHaveLength(1)
      const first = children[0]!
      const epoch1 = initEpoch(first)
      expect(epoch1).toBeGreaterThan(0)
      first.emit('message', {
        type: 'ready',
        protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
        pid: 101
      })

      // Unsettled indexing holds the child past the idle timeout.
      vi.advanceTimersByTime(1_000)
      expect(first.sent).not.toContainEqual({ type: 'shutdown' })

      // Stale epoch messages are ignored and cannot settle the child.
      const status = settledStatus()
      first.emit('message', { type: 'searchState', idle: true, status, epoch: epoch1 - 1 })
      vi.advanceTimersByTime(600)
      expect(first.sent).not.toContainEqual({ type: 'shutdown' })

      // A periodic pass starting (`idle: false`) pauses retirement mid-pass, and a pass that bumps
      // generation resets the idle window.
      first.emit('message', { type: 'searchState', idle: true, status, epoch: epoch1 })
      vi.advanceTimersByTime(300)
      first.emit('message', { type: 'searchState', idle: false, status, epoch: epoch1 })
      vi.advanceTimersByTime(300)
      expect(first.sent).not.toContainEqual({ type: 'shutdown' })

      const updatedStatus = { ...status, generation: status.generation + 1 }
      first.emit('message', {
        type: 'searchState',
        idle: true,
        status: updatedStatus,
        epoch: epoch1
      })
      vi.advanceTimersByTime(250)
      expect(first.sent).not.toContainEqual({ type: 'shutdown' })

      // No-op periodic passes (unchanged generation) pause briefly without resetting elapsed idle time.
      first.emit('message', {
        type: 'searchState',
        idle: false,
        status: updatedStatus,
        epoch: epoch1
      })
      vi.advanceTimersByTime(50)
      first.emit('message', {
        type: 'searchState',
        idle: true,
        status: updatedStatus,
        epoch: epoch1
      })
      vi.advanceTimersByTime(199)
      expect(first.sent).not.toContainEqual({ type: 'shutdown' })
      vi.advanceTimersByTime(1)
      expect(first.sent).toContainEqual({ type: 'shutdown' })

      // Status queries return the cached settled status without respawning the child.
      await expect(client.request({ type: 'request', operation: 'searchStatus' })).resolves.toEqual(
        updatedStatus
      )
      expect(children).toHaveLength(1)

      // Invalidations while retired do not spawn the child; they wait for the next spawn.
      await client.invalidate(['/transcripts/a.jsonl', '/transcripts/b.jsonl'])
      expect(children).toHaveLength(1)

      // Background reconcile wakes the child and delivers deferred invalidations in init.
      vi.advanceTimersByTime(2_000)
      expect(children).toHaveLength(2)
      const second = children[1]!
      expect(second.sent[0]).toMatchObject({
        type: 'init',
        pendingInvalidations: ['/transcripts/a.jsonl', '/transcripts/b.jsonl']
      })

      // A late invalidation arriving while the child is booting is flushed on ready before scans.
      const scanPromise = client.request({
        type: 'request',
        operation: 'scan',
        options: {}
      })
      await client.invalidate(['/transcripts/c.jsonl'])
      second.emit('message', {
        type: 'ready',
        protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
        pid: 102
      })
      await Promise.resolve()
      const typesAfterInit = second.sent
        .slice(1)
        .map((m) =>
          typeof m === 'object' && m !== null && 'type' in m && typeof m.type === 'string'
            ? m.type
            : undefined
        )
      expect(typesAfterInit[0]).toBe('invalidate')
      expect(typesAfterInit[1]).toBe('request')

      // Faulting after settling must still mark search unsettled and respawn after backoff.
      second.emit('message', {
        type: 'searchState',
        idle: true,
        status,
        epoch: initEpoch(second)
      })
      second.emit('exit', 1)
      second.emit('close', 1)
      await expect(scanPromise).rejects.toThrow()
      vi.advanceTimersByTime(1_000)
      expect(children).toHaveLength(3)
    } finally {
      client.dispose()
    }
  })

  it('serves unavailable searchStatus without spawning when disabled and rejects pending ready on dispose', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = new AiVaultScannerServiceClient({
      processFactory: () => {
        const child = new FakeChild()
        children.push(child)
        return fakeProcess(child)
      },
      init: () => ({
        sessionParseCache: null,
        sessionSearch: {
          databasePath: '/tmp/search.sqlite',
          roots: {},
          settings: { enabled: false, historyDays: null }
        }
      }),
      idleTimeoutMs: 500
    })

    await expect(client.request({ type: 'request', operation: 'searchStatus' })).resolves.toEqual(
      unavailableSessionSearchStatus()
    )
    expect(children).toHaveLength(0)

    const scanPromise = client.request({ type: 'request', operation: 'scan', options: {} })
    expect(children).toHaveLength(1)
    client.dispose()
    await expect(scanPromise).rejects.toThrow(/disposed/i)
  })

  it('retires pure background-reconcile wakes after the short grace window unless interactive work arrives', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = new AiVaultScannerServiceClient({
      processFactory: () => {
        const child = new FakeChild()
        children.push(child)
        return fakeProcess(child)
      },
      init: () => ({
        sessionParseCache: null,
        sessionSearch: {
          databasePath: '/tmp/search.sqlite',
          roots: {},
          settings: { enabled: true, historyDays: null }
        }
      }),
      idleTimeoutMs: 60_000,
      backgroundReconcileMs: 120_000
    })

    try {
      client.updateSessionSearch({
        databasePath: '/tmp/search.sqlite',
        roots: {},
        settings: { enabled: true, historyDays: null }
      })
      const first = children[0]!
      const status = settledStatus()
      first.emit('message', {
        type: 'ready',
        protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
        pid: 201
      })
      first.emit('message', { type: 'searchState', idle: true, status, epoch: initEpoch(first) })
      vi.advanceTimersByTime(60_000)
      expect(first.sent).toContainEqual({ type: 'shutdown' })

      // Background reconcile wakes the child and retires after the 15s grace window, not 60s.
      vi.advanceTimersByTime(120_000)
      expect(children).toHaveLength(2)
      const second = children[1]!
      second.emit('message', {
        type: 'ready',
        protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
        pid: 202
      })
      second.emit('message', { type: 'searchState', idle: true, status, epoch: initEpoch(second) })
      vi.advanceTimersByTime(14_999)
      expect(second.sent).not.toContainEqual({ type: 'shutdown' })
      vi.advanceTimersByTime(1)
      expect(second.sent).toContainEqual({ type: 'shutdown' })
    } finally {
      client.dispose()
    }
  })
})
