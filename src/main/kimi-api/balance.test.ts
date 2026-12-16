import { describe, expect, it, vi } from 'vitest'
import { createBalanceService, parseBalance } from './balance'

const sample = (cash = 36, voucher = 6.5, total = 42.5) => ({
  code: 0,
  status: true,
  data: { cash_balance: cash, voucher_balance: voucher, available_balance: total }
})
const marker = 'SYNTHETIC_KIMI_SECRET'
function setup(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  let stored: { key: string; automatic: boolean } | null = { key: marker, automatic: false }
  const vault = {
    read: async () => stored,
    replace: async (next: string | null, automatic = false) => {
      stored = next ? { key: next, automatic } : null
    }
  }
  const changed = vi.fn()
  return {
    service: createBalanceService(vault, { fetch, proxySession: () => null }, changed),
    changed,
    vault
  }
}

describe('Kimi mainland account balance', () => {
  it.each([
    [36, 6.5, 42.5],
    [-5, 10, 10],
    [-5, 0, 0],
    [0.004, 0, 0.004],
    [10.004, 1.004, 11.008]
  ])('preserves %s cash and %s voucher', (cash, voucher, total) => {
    expect(parseBalance(sample(cash, voucher, total))).toEqual({
      currencyCode: 'CNY',
      total,
      granted: voucher,
      toppedUp: cash
    })
  })
  it('rejects invalid business status, negative voucher, invalid cash debt total and non-numbers', () => {
    for (const entry of [
      null,
      {},
      sample(10, -1, 9),
      sample(-5, 10, 5),
      sample(0, 0, -1),
      sample(Number.NaN),
      sample(Infinity),
      { ...sample(), code: 1 },
      { ...sample(), status: false },
      { ...sample(), data: { ...sample().data, cash_balance: '1' } },
      { ...sample(), data: {} }
    ]) {
      expect(parseBalance(entry)).toBeNull()
    }
  })
  it('defaults to offline, coalesces windows, only sends to the fixed CN endpoint and emits empty events', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(sample()))
    const { service, changed } = setup(fetch)
    await service.read()
    await service.refresh(false)
    expect(fetch).not.toHaveBeenCalled()
    await service.automatic(true)
    const [a, b] = await Promise.all([service.refresh(true), service.refresh(true)])
    expect(a.entry?.total).toBe(42.5)
    expect(b).toEqual(a)
    await service.refresh(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.moonshot.cn/v1/users/me/balance',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${marker}`, Accept: 'application/json' }
      })
    )
    expect(changed.mock.calls.every((args) => args.length === 0)).toBe(true)
    expect(JSON.stringify(a)).not.toContain(marker)
  })
  it.each([401, 403])('clears cached money and pauses automatic polling on %s', async (status) => {
    let calls = 0
    const { service, vault } = setup(async () =>
      ++calls === 1 ? Response.json(sample()) : new Response(marker, { status })
    )
    await service.automatic(true)
    await service.refresh(true)
    const result = await service.refresh(true)
    expect(result.error).toBe(status === 401 ? 'unauthorized' : 'forbidden')
    expect(result.entry).toBeNull()
    expect(result.updatedAt).toBeNull()
    expect(result.automatic).toBe(false)
    expect((await vault.read())?.automatic).toBe(false)
  })
  it('retains the timestamp only for the same credential, suppresses rate-limited retries and never returns raw errors', async () => {
    let calls = 0
    const { service } = setup(async () => {
      calls++
      if (calls === 1) {
        return Response.json(sample())
      }
      if (calls === 2) {
        throw new Error(marker)
      }
      if (calls === 3) {
        return Response.json({ message: marker })
      }
      if (calls === 4) {
        return new Response(marker, { status: 503 })
      }
      if (calls === 5) {
        return new Response(' '.repeat(33000) + JSON.stringify(sample()))
      }
      return new Response(marker, { status: 429, headers: { 'retry-after': '120' } })
    })
    const good = await service.refresh(true)
    for (const error of ['network', 'invalid', 'service', 'invalid', 'limited', 'limited']) {
      const result = await service.refresh(true)
      expect(result.error).toBe(error)
      expect(result.entry).toEqual(good.entry)
      expect(result.updatedAt).toBe(good.updatedAt)
      expect(JSON.stringify(result)).not.toContain(marker)
    }
    expect(calls).toBe(6)
    expect((await service.replace('second')).entry).toBeNull()
    expect((await service.refresh(true)).entry).toBeNull()
  })
  it.each(['second', null])('drops late results after replace or removal (%s)', async (next) => {
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<Response>()
    const { service } = setup(async () => {
      started.resolve()
      return late.promise
    })
    const first = service.refresh(true)
    await started.promise
    await service.replace(next)
    late.resolve(Response.json(sample()))
    expect((await first).entry).toBeNull()
    expect((await service.read()).configured).toBe(next !== null)
  })
  it('keeps the second account when the first response arrives last', async () => {
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<Response>()
    let requests = 0
    const { service } = setup(async () => {
      if (++requests === 1) {
        started.resolve()
        return late.promise
      }
      return Response.json(sample(123, 0, 123))
    })
    const first = service.refresh(true)
    await started.promise
    await service.replace('second')
    expect((await service.refresh(true)).entry?.total).toBe(123)
    late.resolve(Response.json(sample()))
    await first
    expect((await service.read()).entry?.total).toBe(123)
  })
  it('rejects invalid JSON and never turns it into a zero balance', async () => {
    const { service } = setup(async () => new Response('{"status":'))
    const result = await service.refresh(true)
    expect(result.error).toBe('invalid')
    expect(result.entry).toBeNull()
  })
  it('detects an external credential replacement and keeps storage errors opaque', async () => {
    const { service, vault } = setup(async () => Response.json(sample()))
    await service.refresh(true)
    await vault.replace('other')
    expect((await service.read()).entry).toBeNull()
    vault.replace = async () => {
      throw new Error(marker)
    }
    await expect(service.replace('third')).rejects.toThrow('Secure storage failed')
    expect((await service.read()).entry).toBeNull()
  })
})

it('restores explicit opt-in across restarts without restoring a balance or sharing consent with another key', async () => {
  const { vault, service } = setup(async () => Response.json(sample()))
  const restart = () =>
    createBalanceService(
      vault,
      { proxySession: () => null, fetch: async () => Response.json(sample()) },
      () => {}
    )
  await service.automatic(true)
  await service.refresh(true)
  const restored = restart()
  const state = await restored.read()
  expect(state.automatic).toBe(true)
  expect(state.entry).toBeNull()
  expect(state.updatedAt).toBeNull()
  expect((await restored.refresh(false)).entry?.total).toBe(42.5)
  await restored.automatic(false)
  expect((await restart().read()).automatic).toBe(false)
  await restored.automatic(true)
  await restored.replace('next')
  expect((await restart().read()).automatic).toBe(false)
  await restored.automatic(true)
  await restored.replace(null)
  expect((await restart().read()).configured).toBe(false)
})

it('does not report a saved preference when durable storage fails', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vault.replace = async () => {
    throw new Error(marker)
  }
  await expect(service.automatic(true)).rejects.toThrow('Secure storage failed')
  expect((await service.read()).automatic).toBe(false)
})
