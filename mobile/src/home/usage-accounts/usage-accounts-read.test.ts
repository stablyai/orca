import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { readAccountsOnce, readIsNewest } from './usage-accounts-read'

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

function client(reply: () => Promise<RpcResponse>, lastConnectedAt: () => number | null) {
  return { sendRequest: reply, getLastConnectedAt: lastConnectedAt }
}

describe('readAccountsOnce', () => {
  it('returns the snapshot, dated by when it was sent', async () => {
    const outcome = await readAccountsOnce(
      client(
        async () => ({ id: '1', ok: true, result: snapshot }),
        () => 50
      ),
      () => 100
    )
    expect(outcome).toMatchObject({ kind: 'snapshot', sentAt: 100 })
  })

  it('fails on an error reply or a snapshot this phone cannot read', async () => {
    const error = await readAccountsOnce(
      client(
        async () => ({ id: '1', ok: false, error: { code: 'method_not_found', message: 'nope' } }),
        () => 50
      ),
      () => 100
    )
    expect(error).toEqual({ kind: 'failed', sentAt: 100 })
    const unreadable = await readAccountsOnce(
      client(
        async () => ({ id: '1', ok: true, result: { claude: 1 } }),
        () => 50
      ),
      () => 100
    )
    expect(unreadable).toEqual({ kind: 'failed', sentAt: 100 })
  })

  it('drops a reply that settles after a reconnect, success or failure', async () => {
    let connectedAt = 50
    const reconnecting = (result: RpcResponse) =>
      client(
        async () => {
          connectedAt = 150
          return result
        },
        () => connectedAt
      )
    expect(
      await readAccountsOnce(reconnecting({ id: '1', ok: true, result: snapshot }), () => 100)
    ).toEqual({ kind: 'superseded' })
    connectedAt = 50
    expect(
      await readAccountsOnce(
        reconnecting({ id: '1', ok: false, error: { code: 'x', message: 'closed' } }),
        () => 100
      )
    ).toEqual({ kind: 'superseded' })
  })
})

describe('readIsNewest', () => {
  it('lets a read land only over data no newer than its send', () => {
    expect(readIsNewest(100, 0)).toBe(true)
    expect(readIsNewest(100, 100)).toBe(true)
    expect(readIsNewest(100, 120)).toBe(false)
  })
})
