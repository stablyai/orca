import { describe, expect, it, vi } from 'vitest'
import { canPollKimi, canRefreshKimi } from '../../shared/agent-usage/kimi-api'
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
  const restart = () => createBalanceService(vault, { fetch, proxySession: () => null }, changed)
  return {
    service: restart(),
    restart,
    changed,
    vault
  }
}

async function setAutomatic(service: ReturnType<typeof createBalanceService>, enabled: boolean) {
  return service.automatic(enabled, (await service.read()).preferenceRevision)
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
    await setAutomatic(service, true)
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
    await setAutomatic(service, true)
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
  const { service, restart } = setup(async () => Response.json(sample()))
  await setAutomatic(service, true)
  await service.refresh(true)
  const restored = restart()
  const state = await restored.read()
  expect(state.automatic).toBe(true)
  expect(state.entry).toBeNull()
  expect(state.updatedAt).toBeNull()
  expect((await restored.refresh(false)).entry?.total).toBe(42.5)
  await setAutomatic(restored, false)
  expect((await restart().read()).automatic).toBe(false)
  await setAutomatic(restored, true)
  await restored.replace('next')
  expect((await restart().read()).automatic).toBe(false)
  await setAutomatic(restored, true)
  await restored.replace(null)
  expect((await restart().read()).configured).toBe(false)
})

it('does not report a saved preference when durable storage fails', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vault.replace = async () => {
    throw new Error(marker)
  }
  await expect(setAutomatic(service, true)).rejects.toThrow('Secure storage failed')
  expect((await service.read()).automatic).toBe(false)
})

it.each([401, 403])(
  'keeps polling paused after a %s and a failed opt-out until saved',
  async (status) => {
    let calls = 0
    const { service, vault } = setup(async () =>
      ++calls === 1 ? new Response(null, { status }) : Response.json(sample())
    )
    await setAutomatic(service, true)
    vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error(marker))
    const rejected = await service.refresh(true)
    expect(rejected).toMatchObject({
      automatic: true,
      pendingAutomatic: false,
      error: status === 401 ? 'unauthorized' : 'forbidden',
      entry: null
    })
    expect((await vault.read())?.automatic).toBe(true)
    if (status === 403) {
      const recovered = await service.refresh(true)
      expect(recovered).toMatchObject({
        error: null,
        entry: { total: 42.5 },
        pendingAutomatic: false
      })
      expect(canPollKimi(recovered)).toBe(false)
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
      try {
        await service.refresh(false)
        expect(calls).toBe(2)
      } finally {
        clock.mockRestore()
      }
    }
    expect(await setAutomatic(service, false)).toMatchObject({
      automatic: false,
      pendingAutomatic: null
    })
    expect((await vault.read())?.automatic).toBe(false)
  }
)

it.each([true, false])(
  'reconciles published automatic=%s without claiming durability',
  async (enabled) => {
    const { service, vault, restart } = setup(async () => Response.json(sample()))
    await setAutomatic(service, !enabled)
    const write = vault.replace
    vi.spyOn(vault, 'replace').mockImplementationOnce(async (key, automatic) => {
      await write(key, automatic)
      throw new Error(marker)
    })
    await expect(setAutomatic(service, enabled)).rejects.toThrow('Secure storage failed')
    const observed = await service.read()
    expect(observed).toMatchObject({ automatic: enabled, pendingAutomatic: enabled })
    expect((await restart().read()).automatic).toBe(enabled)
    expect(canPollKimi(observed)).toBe(false)
    expect((await service.refresh(false)).entry).toBeNull()
    expect((await service.refresh(true)).pendingAutomatic).toBe(enabled)
    vi.mocked(vault.replace).mockRejectedValueOnce(new Error(marker))
    await expect(setAutomatic(service, enabled)).rejects.toThrow('Secure storage failed')
    const saved = await setAutomatic(service, enabled)
    expect(saved.pendingAutomatic).toBeNull()
    expect(canPollKimi(saved)).toBe(enabled)
  }
)

it('can manually retry an initially inaccessible vault but never queries without a key', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
  const initial = await service.read()
  expect(initial).toMatchObject({ configured: false, error: 'storage' })
  expect(canRefreshKimi(initial)).toBe(true)
  expect(await service.refresh(true)).toMatchObject({
    configured: true,
    error: null,
    entry: { total: 42.5 }
  })
  await service.replace(null)
  expect(canRefreshKimi(await service.read())).toBe(false)
  expect((await service.refresh(true)).entry).toBeNull()
})

it('allows recovery from a failed readback without losing the pause or applying it to another key', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  await setAutomatic(service, true)
  const write = vault.replace
  vi.spyOn(vault, 'replace').mockImplementationOnce(async () => {
    vi.spyOn(vault, 'read').mockRejectedValue(new Error(marker))
    throw new Error(marker)
  })
  await expect(setAutomatic(service, false)).rejects.toThrow('Secure storage failed')
  const unavailable = await service.read()
  expect(unavailable).toMatchObject({
    configured: false,
    error: 'storage',
    pendingAutomatic: false
  })
  expect(canRefreshKimi(unavailable)).toBe(true)
  expect(canPollKimi(unavailable)).toBe(false)
  vi.mocked(vault.read).mockRestore()
  expect(await service.refresh(true)).toMatchObject({
    automatic: true,
    pendingAutomatic: false,
    entry: { total: 42.5 }
  })
  const stale = await service.read()
  await write('other', true)
  await expect(service.automatic(false, stale.preferenceRevision)).rejects.toThrow('out of date')
  expect(await service.read()).toMatchObject({
    automatic: true,
    pendingAutomatic: null,
    entry: null
  })
  await write('other', false)
  expect((await service.read()).automatic).toBe(false)
})

it('honors Retry-After by key across resets, failed changes, removal and switching back', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    let calls = 0
    const { service, vault } = setup(async () =>
      ++calls === 1
        ? new Response(null, { status: 429, headers: { 'retry-after': '120' } })
        : Response.json(sample())
    )
    const limited = { error: 'limited', retryAt: 1_120_000 }
    expect(await service.refresh(true)).toMatchObject(limited)
    expect(await service.replace(` ${marker} `)).toMatchObject(limited)
    expect(await service.refresh(true)).toMatchObject(limited)
    const writes = vi.spyOn(vault, 'replace')
    for (const next of ['other', null]) {
      writes.mockRejectedValueOnce(new Error(marker))
      await expect(service.replace(next)).rejects.toThrow('Secure storage failed')
      expect(await service.refresh(true)).toMatchObject(limited)
    }
    await service.replace('other')
    expect((await service.refresh(true)).entry?.total).toBe(42.5)
    await service.replace(null)
    await service.replace(marker)
    await setAutomatic(service, true)
    clock.mockReturnValue(1_119_999)
    expect(await service.refresh(false)).toMatchObject(limited)
    expect(await service.refresh(true)).toMatchObject(limited)
    expect(calls).toBe(2)
    clock.mockReturnValue(1_120_000)
    expect(await service.refresh(true)).toMatchObject({
      error: null,
      retryAt: null,
      entry: { total: 42.5 }
    })
  } finally {
    clock.mockRestore()
  }
})

it('rejects an old opt-in retry even after another reader has already observed the new key', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error(marker))
  await expect(setAutomatic(service, true)).rejects.toThrow('Secure storage failed')
  const stale = await service.read()
  expect(stale.pendingAutomatic).toBe(true)
  await vault.replace('other')
  const observed = service.read()
  const retry = service.automatic(true, stale.preferenceRevision)
  expect((await observed).automatic).toBe(false)
  await expect(retry).rejects.toThrow('out of date')
  expect(await vault.read()).toEqual({ key: 'other', automatic: false })
  expect((await service.refresh(false)).entry).toBeNull()
})

it('rejects a stale toggle after replacing even the same key and after a newer preference wins', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const old = await service.read()
  const replaced = service.replace(marker)
  const toggle = service.automatic(true, old.preferenceRevision)
  const fresh = await replaced
  await expect(toggle).rejects.toThrow('out of date')
  const enabled = await service.automatic(true, fresh.preferenceRevision)
  await service.automatic(false, enabled.preferenceRevision)
  await expect(service.automatic(true, fresh.preferenceRevision)).rejects.toThrow('out of date')
  expect((await vault.read())?.automatic).toBe(false)
})

it.each([401, 403])(
  'keeps the session paused when the vault recheck after %s fails',
  async (status) => {
    let calls = 0
    const { service, vault } = setup(async () => {
      if (++calls === 1) {
        vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
        return new Response(null, { status })
      }
      return Response.json(sample())
    })
    await setAutomatic(service, true)
    expect(await service.refresh(false)).toMatchObject({
      error: 'storage',
      pendingAutomatic: false
    })
    const recovered = await service.read()
    expect(recovered).toMatchObject({ automatic: true, pendingAutomatic: false })
    expect(canPollKimi(recovered)).toBe(false)
    await service.refresh(false)
    expect(calls).toBe(1)
    const manual = await service.refresh(true)
    expect(manual).toMatchObject({ entry: { total: 42.5 }, pendingAutomatic: false })
    expect(await service.automatic(false, manual.preferenceRevision)).toMatchObject({
      automatic: false,
      pendingAutomatic: null
    })
    expect((await vault.read())?.automatic).toBe(false)
  }
)

it.each([marker, 'other', null])(
  'records a 429 while a credential change (%s) is still writing',
  async (next) => {
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    const writing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    let calls = 0
    const { service, vault } = setup(async () => {
      if (++calls > 1) {
        return Response.json(sample())
      }
      started.resolve()
      return response.promise
    })
    const write = vault.replace
    vi.spyOn(vault, 'replace').mockImplementationOnce(async (key) => {
      writing.resolve()
      await finish.promise
      if (key !== marker) {
        throw new Error('Failed before rename')
      }
      await write(key)
    })
    const first = service.refresh(true)
    await started.promise
    const mutation = service.replace(next)
    await writing.promise
    const queued = service.refresh(true)
    response.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
    await new Promise<void>((resolve) => setImmediate(resolve))
    finish.resolve()
    await (next === marker ? mutation : expect(mutation).rejects.toThrow('Secure storage failed'))
    expect(await queued).toMatchObject({ error: 'limited', entry: null })
    await first
    const snapshot = await service.refresh(true)
    expect(snapshot.error).toBe('limited')
    expect(snapshot.retryAt).toBeGreaterThan(Date.now())
    expect(calls).toBe(1)
  }
)

it('keeps the longer deadline when an older response arrives late without leaking limits to another key', async () => {
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<Response>()
  let calls = 0
  const { service } = setup(async () => {
    if (++calls === 1) {
      started.resolve()
      return late.promise
    }
    return calls === 2
      ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      : Response.json(sample())
  })
  const first = service.refresh(true)
  await started.promise
  await service.replace(marker)
  const limited = await service.refresh(true)
  late.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
  await first
  expect((await service.read()).retryAt).toBe(limited.retryAt)
  await service.replace('other')
  expect(await service.refresh(true)).toMatchObject({ entry: { total: 42.5 }, retryAt: null })
  expect((await service.replace(marker)).retryAt).toBe(limited.retryAt)
})

it('pauses before a queued automatic refresh can recover from a concurrent failed read', async () => {
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const reading = Promise.withResolvers<void>()
  const unavailable = Promise.withResolvers<never>()
  let calls = 0
  const { service, vault } = setup(async () => {
    started.resolve()
    return ++calls === 1 ? response.promise : Response.json(sample())
  })
  await setAutomatic(service, true)
  const first = service.refresh(false)
  await started.promise
  vi.spyOn(vault, 'read').mockImplementationOnce(() => {
    reading.resolve()
    return unavailable.promise
  })
  const read = service.read()
  await reading.promise
  const queued = service.refresh(false)
  response.resolve(new Response(null, { status: 403 }))
  await new Promise<void>((resolve) => setImmediate(resolve))
  unavailable.reject(new Error(marker))
  expect(await read).toMatchObject({ error: 'storage', pendingAutomatic: false })
  expect(await queued).toMatchObject({ automatic: true, pendingAutomatic: false, entry: null })
  await first
  expect(calls).toBe(1)
})

it.each([200, 429])(
  'displays the longest same-key deadline even after a newer %s',
  async (status) => {
    const started = Promise.withResolvers<void>()
    const older = Promise.withResolvers<Response>()
    const newer = Promise.withResolvers<Response>()
    let calls = 0
    const { service } = setup(async () => {
      started.resolve()
      return ++calls === 1 ? older.promise : newer.promise
    })
    const first = service.refresh(true)
    await started.promise
    await service.replace(marker)
    const second = service.refresh(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    older.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
    const limited = await first
    expect(limited.retryAt).toBeGreaterThan(Date.now())
    newer.resolve(
      status === 200
        ? Response.json(sample())
        : new Response(null, { status, headers: { 'Retry-After': '1' } })
    )
    expect(await second).toMatchObject({ error: 'limited', retryAt: limited.retryAt })
    await service.refresh(true)
    expect(calls).toBe(2)
  }
)
