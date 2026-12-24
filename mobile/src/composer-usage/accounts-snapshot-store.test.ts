import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { readAccountsSnapshot, subscribeAccountsSnapshot } from './accounts-snapshot-store'

const SNAPSHOT = {
  claude: { accounts: [], activeAccountId: null },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: null,
    codex: null,
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
}

const CLAUDE_SNAPSHOT = {
  ...SNAPSHOT,
  rateLimits: {
    ...SNAPSHOT.rateLimits,
    claude: {
      provider: 'claude',
      session: { usedPercent: 12, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: { usedPercent: 6, windowMinutes: 10080, resetsAt: null, resetDescription: null },
      updatedAt: 1700000000000,
      error: null,
      status: 'ok'
    }
  }
}

function fakeClient(listResult?: unknown) {
  let push: ((payload: unknown) => void) | null = null
  const unsubscribe = vi.fn()
  const subscribe = vi.fn((_method: string, _params: unknown, onData: (p: unknown) => void) => {
    push = onData
    return unsubscribe
  })
  const sendRequest = vi.fn(() =>
    listResult === undefined
      ? new Promise<RpcResponse>(() => undefined)
      : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture mimics an accounts.list RPC response.
        Promise.resolve({ ok: true, result: listResult } as RpcResponse)
  )
  const raw: Pick<RpcClient, 'subscribe' | 'sendRequest'> = { subscribe, sendRequest }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store only calls subscribe and sendRequest, which the fake implements.
  const client = raw as RpcClient
  return {
    client,
    subscribe,
    sendRequest,
    unsubscribe,
    push: (payload: unknown) => push?.(payload)
  }
}

describe('subscribeAccountsSnapshot', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shares one accounts stream across composers and closes it after the last leaves', () => {
    vi.useFakeTimers()
    const fake = fakeClient()
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = subscribeAccountsSnapshot(fake.client, first)
    const stopSecond = subscribeAccountsSnapshot(fake.client, second)
    expect(fake.subscribe).toHaveBeenCalledTimes(1)

    fake.push({ type: 'ready', snapshot: SNAPSHOT })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    stopFirst()
    stopSecond()
    vi.runAllTimers()
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('keeps the newer list snapshot when retries finish out of order', async () => {
    const fake = fakeClient()
    let finishEarlier: (response: RpcResponse) => void = () => {}
    fake.sendRequest
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishEarlier = resolve
          })
      )
      .mockResolvedValueOnce({ id: 'later', ok: true, result: CLAUDE_SNAPSHOT })
    const stop = subscribeAccountsSnapshot(fake.client, () => undefined)

    fake.push({ type: 'error' })
    await Promise.resolve()
    finishEarlier({ id: 'earlier', ok: true, result: SNAPSHOT })
    await Promise.resolve()

    expect(readAccountsSnapshot(fake.client)?.rateLimits.claude?.session?.usedPercent).toBe(12)
    stop()
  })

  it('refreshes via accounts.list on stream error without dropping the last good snapshot', async () => {
    const fake = fakeClient(CLAUDE_SNAPSHOT)
    const listener = vi.fn()
    const stop = subscribeAccountsSnapshot(fake.client, listener)

    fake.push({ type: 'ready', snapshot: SNAPSHOT })
    expect(readAccountsSnapshot(fake.client)?.rateLimits.claude).toBeNull()

    fake.push({ type: 'error', error: 'resync' })
    // Last snapshot stays intact while accounts.list refreshes.
    expect(readAccountsSnapshot(fake.client)).not.toBeNull()
    await Promise.resolve()
    await Promise.resolve()

    expect(fake.sendRequest).toHaveBeenCalledTimes(2)
    expect(readAccountsSnapshot(fake.client)?.rateLimits.claude?.session?.usedPercent).toBe(12)
    stop()
  })
})
