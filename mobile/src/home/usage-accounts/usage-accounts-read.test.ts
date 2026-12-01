import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { readAccountsOnce, readShouldLand } from './usage-accounts-read'

const snapshot = {
  claude: { accounts: [], activeAccountId: null },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: null,
    codex: null,
    claudeTarget: { runtime: 'host', wslDistro: null },
    codexTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
}

// The reply settles 100 ms after it was sent, so a read dated at settle time would show up as 1100.
function client(result: RpcResponse, connection = { connectedAt: 50, generation: 1 }) {
  return {
    sendRequest: async () => {
      vi.advanceTimersByTime(100)
      return result
    },
    getLastConnectedAt: () => connection.connectedAt,
    getGeneration: () => connection.generation
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('readAccountsOnce', () => {
  it('returns the snapshot, dated by when it was sent', async () => {
    const outcome = await readAccountsOnce(client({ id: '1', ok: true, result: snapshot }))
    expect(outcome).toMatchObject({ kind: 'snapshot', sentAt: 1000 })
  })

  it('is never dated before the connection it was sent on', async () => {
    const outcome = await readAccountsOnce(
      client({ id: '1', ok: true, result: snapshot }, { connectedAt: 5000, generation: 1 })
    )
    expect(outcome).toMatchObject({ kind: 'snapshot', sentAt: 5000 })
  })

  it('fails on an error reply or a snapshot this phone cannot read, dated by the send', async () => {
    expect(
      await readAccountsOnce(
        client({ id: '1', ok: false, error: { code: 'method_not_found', message: 'nope' } })
      )
    ).toEqual({ kind: 'failed', sentAt: 1000 })
    vi.setSystemTime(1000)
    expect(await readAccountsOnce(client({ id: '1', ok: true, result: { claude: 1 } }))).toEqual({
      kind: 'failed',
      sentAt: 1000
    })
  })

  it('drops a reply when the connection or its generation changed while it was out', async () => {
    for (const change of [
      (c: { connectedAt: number; generation: number }) => (c.connectedAt = 1050),
      (c: { connectedAt: number; generation: number }) => (c.generation = 2)
    ]) {
      for (const result of [
        { id: '1', ok: true, result: snapshot } as const,
        { id: '1', ok: false, error: { code: 'x', message: 'closed' } } as const
      ]) {
        const connection = { connectedAt: 50, generation: 1 }
        const reading = client(result, connection)
        const send = reading.sendRequest
        reading.sendRequest = async () => {
          change(connection)
          return send()
        }
        expect(await readAccountsOnce(reading)).toEqual({ kind: 'superseded' })
      }
    }
  })
})

describe('readShouldLand', () => {
  const sentAt = 1000
  it('replaces nothing, an unreadable snapshot, or a restored one, whatever their dates', () => {
    expect(readShouldLand(sentAt, { data: undefined, dataUpdatedAt: 0, restored: false })).toBe(
      true
    )
    expect(readShouldLand(sentAt, { data: null, dataUpdatedAt: 5000, restored: false })).toBe(true)
    expect(readShouldLand(sentAt, { data: snapshot, dataUpdatedAt: 5000, restored: true })).toBe(
      true
    )
  })

  it('replaces a read snapshot only when it is no newer than the send', () => {
    expect(readShouldLand(sentAt, { data: snapshot, dataUpdatedAt: 1000, restored: false })).toBe(
      true
    )
    expect(readShouldLand(sentAt, { data: snapshot, dataUpdatedAt: 1001, restored: false })).toBe(
      false
    )
  })
})
