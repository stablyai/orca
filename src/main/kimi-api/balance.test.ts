import { describe, expect, it, vi } from 'vitest'
import { canPollKimi, canRefreshKimi } from '../../shared/agent-usage/kimi-api'
import {
  changeKey,
  manualRefresh,
  marker,
  sample,
  setAutomatic,
  setup
} from './balance-service-fixture'

describe('Kimi mainland account balance', () => {
  it('defaults to offline, coalesces windows, only sends to the fixed CN endpoint and emits empty events', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(sample()))
    const { service, changed } = setup(fetch)
    await service.read()
    await service.refresh(false)
    expect(fetch).not.toHaveBeenCalled()
    await setAutomatic(service, true)
    const [a, b] = await Promise.all([manualRefresh(service), manualRefresh(service)])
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
    await manualRefresh(service)
    const result = await manualRefresh(service)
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
    const good = await manualRefresh(service)
    for (const error of ['network', 'invalid', 'service', 'invalid', 'limited', 'limited']) {
      const result = await manualRefresh(service)
      expect(result.error).toBe(error)
      expect(result.entry).toEqual(good.entry)
      expect(result.updatedAt).toBe(good.updatedAt)
      expect(JSON.stringify(result)).not.toContain(marker)
    }
    expect(calls).toBe(6)
    expect((await changeKey(service, 'second')).entry).toBeNull()
    expect((await manualRefresh(service)).entry).toBeNull()
  })
  it.each(['second', null])('drops late results after replace or removal (%s)', async (next) => {
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<Response>()
    const { service } = setup(async () => {
      started.resolve()
      return late.promise
    })
    const first = manualRefresh(service)
    await started.promise
    await changeKey(service, next)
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
    const first = manualRefresh(service)
    await started.promise
    await changeKey(service, 'second')
    expect((await manualRefresh(service)).entry?.total).toBe(123)
    late.resolve(Response.json(sample()))
    await first
    expect((await service.read()).entry?.total).toBe(123)
  })
  it('rejects invalid JSON and never turns it into a zero balance', async () => {
    const { service } = setup(async () => new Response('{"status":'))
    const result = await manualRefresh(service)
    expect(result.error).toBe('invalid')
    expect(result.entry).toBeNull()
  })
  it('detects an external credential replacement and keeps storage errors opaque', async () => {
    const { service, vault } = setup(async () => Response.json(sample()))
    await manualRefresh(service)
    await vault.replace('other')
    expect((await service.read()).entry).toBeNull()
    vault.replace = async () => {
      throw new Error(marker)
    }
    expect(await changeKey(service, 'third')).toMatchObject({
      keyChangeError: 'different',
      configured: true
    })
    expect((await service.read()).entry).toBeNull()
  })
})

it('restores explicit opt-in across restarts without restoring a balance or sharing consent with another key', async () => {
  const { service, restart } = setup(async () => Response.json(sample()))
  await setAutomatic(service, true)
  await manualRefresh(service)
  const restored = restart()
  const state = await restored.read()
  expect(state.automatic).toBe(true)
  expect(state.entry).toBeNull()
  expect(state.updatedAt).toBeNull()
  expect((await restored.refresh(false)).entry?.total).toBe(42.5)
  await setAutomatic(restored, false)
  expect((await restart().read()).automatic).toBe(false)
  await setAutomatic(restored, true)
  await changeKey(restored, 'next')
  expect((await restart().read()).automatic).toBe(false)
  await setAutomatic(restored, true)
  await changeKey(restored, null)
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
    const rejected = await manualRefresh(service)
    expect(rejected).toMatchObject({
      automatic: true,
      pendingAutomatic: false,
      error: status === 401 ? 'unauthorized' : 'forbidden',
      entry: null
    })
    expect((await vault.read())?.automatic).toBe(true)
    if (status === 403) {
      const recovered = await manualRefresh(service)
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
    expect((await manualRefresh(service)).pendingAutomatic).toBe(enabled)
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
  expect(await service.refresh(true, initial.preferenceRevision)).toMatchObject({
    configured: true,
    error: null,
    entry: { total: 42.5 }
  })
  await changeKey(service, null)
  expect(canRefreshKimi(await service.read())).toBe(false)
  expect((await manualRefresh(service)).entry).toBeNull()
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
  expect(await service.refresh(true, unavailable.preferenceRevision)).toMatchObject({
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
    expect(await manualRefresh(service)).toMatchObject(limited)
    expect(await changeKey(service, ` ${marker} `)).toMatchObject(limited)
    expect(await manualRefresh(service)).toMatchObject(limited)
    const writes = vi.spyOn(vault, 'replace')
    for (const next of ['other', null]) {
      writes.mockRejectedValueOnce(new Error(marker))
      expect((await changeKey(service, next)).keyChangeError).toBe('different')
      expect(await manualRefresh(service)).toMatchObject(limited)
    }
    await changeKey(service, 'other')
    expect((await manualRefresh(service)).entry?.total).toBe(42.5)
    await changeKey(service, null)
    await changeKey(service, marker)
    await setAutomatic(service, true)
    clock.mockReturnValue(1_119_999)
    expect(await service.refresh(false)).toMatchObject(limited)
    expect(await manualRefresh(service)).toMatchObject(limited)
    expect(calls).toBe(2)
    clock.mockReturnValue(1_120_000)
    expect(await manualRefresh(service)).toMatchObject({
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
  expect(await vault.read()).toEqual({ key: 'other', automatic: false, hidden: false })
  expect((await service.refresh(false)).entry).toBeNull()
})

it('rejects a stale toggle after replacing even the same key and after a newer preference wins', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const old = await service.read()
  const replaced = service.replace(marker, old.preferenceRevision)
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
    const manual = await manualRefresh(service)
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
    const first = manualRefresh(service)
    await started.promise
    const prior = await service.read()
    const mutation = changeKey(service, next)
    await writing.promise
    const queued = service.refresh(true, prior.preferenceRevision)
    response.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
    await new Promise<void>((resolve) => setImmediate(resolve))
    finish.resolve()
    expect((await mutation).keyChangeError).toBe(next === marker ? undefined : 'different')
    expect(await queued).toMatchObject({ error: 'limited', entry: null })
    await first
    const snapshot = await manualRefresh(service)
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
  const first = manualRefresh(service)
  await started.promise
  await changeKey(service, marker)
  const limited = await manualRefresh(service)
  late.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }))
  await first
  expect((await service.read()).retryAt).toBe(limited.retryAt)
  await changeKey(service, 'other')
  expect(await manualRefresh(service)).toMatchObject({ entry: { total: 42.5 }, retryAt: null })
  expect((await changeKey(service, marker)).retryAt).toBe(limited.retryAt)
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
    const first = manualRefresh(service)
    await started.promise
    await changeKey(service, marker)
    const second = manualRefresh(service)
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
    await manualRefresh(service)
    expect(calls).toBe(2)
  }
)

it.each(['read', 'replace', 'remove'])(
  'keeps the polling interval after a failed %s on the same key',
  async (operation) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    try {
      let calls = 0
      const { service, vault } = setup(async () => Response.json(sample(++calls, 0, calls)))
      await setAutomatic(service, true)
      expect((await service.refresh(false)).entry?.total).toBe(1)
      if (operation === 'read') {
        vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
        expect((await service.read()).error).toBe('storage')
      } else {
        vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error(marker))
        await changeKey(service, operation === 'remove' ? null : 'other')
      }
      clock.mockReturnValue(899_999)
      await service.refresh(false)
      expect(calls).toBe(1)
      clock.mockReturnValue(900_000)
      expect((await service.refresh(false)).entry?.total).toBe(2)
      await vault.replace('other', true)
      expect((await service.refresh(false)).entry?.total).toBe(3)
    } finally {
      clock.mockRestore()
    }
  }
)

it.each([200, 401, 403])(
  'returns a live 429 to a caller queued after a previous %s',
  async (status) => {
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let calls = 0
    const { service, vault } = setup(async () => {
      if (++calls === 1) {
        return status === 200 ? Response.json(sample()) : new Response(null, { status })
      }
      started.resolve()
      return response.promise
    })
    const { preferenceRevision } = await manualRefresh(service)
    const first = service.refresh(true, preferenceRevision)
    await started.promise
    const read = vault.read
    vi.spyOn(vault, 'read').mockImplementationOnce(async () => {
      reading.resolve()
      await release.promise
      return read()
    })
    const blocker = service.read()
    await reading.promise
    const queued = service.refresh(true, preferenceRevision)
    response.resolve(new Response(null, { status: 429, headers: { 'retry-after': '120' } }))
    await new Promise<void>((resolve) => setImmediate(resolve))
    release.resolve()
    await blocker
    const result = await queued
    expect(result).toMatchObject({
      entry: status === 200 ? { total: 42.5 } : null,
      error: 'limited'
    })
    expect(result.retryAt).toBeGreaterThan(Date.now())
    expect(result.retryAt).toBe((await first).retryAt)
    expect(calls).toBe(2)
  }
)

it.each([true, false])(
  'reconciles an unconfirmed replacement even if readback initially fails (%s)',
  async (unavailable) => {
    const { service, vault } = setup(async () => Response.json(sample()))
    const old = await manualRefresh(service)
    const write = vault.replace
    vi.spyOn(vault, 'replace').mockImplementationOnce(async (key) => {
      await write(key)
      if (unavailable) {
        vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
      }
      throw new Error('Directory sync failed')
    })
    const result = await changeKey(service, 'new-secret')
    expect(result.keyChangeError).toBe(unavailable ? 'unknown' : 'unconfirmed')
    expect(JSON.stringify(result)).not.toContain('new-secret')
    const recovered = await service.read()
    expect(recovered).toMatchObject({
      keyChangeError: 'unconfirmed',
      automatic: false,
      entry: null
    })
    expect((await service.refresh(true, old.preferenceRevision)).entry).toBeNull()
    expect((await manualRefresh(service)).keyChangeError).toBe('unconfirmed')
    expect((await changeKey(service, 'new-secret')).keyChangeError).toBeUndefined()
  }
)

it('reports when no key can be found after a failed save', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  await changeKey(service, null)
  vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error(marker))
  expect(await changeKey(service, 'new-secret')).toMatchObject({
    configured: false,
    keyChangeError: 'absent'
  })
})

it('never sends a manual query for a replacement from an older snapshot', async () => {
  let calls = 0
  const { service, vault } = setup(async () => {
    calls++
    return Response.json(sample())
  })
  const old = await manualRefresh(service)
  const mutation = service.replace('second', old.preferenceRevision)
  const stale = service.refresh(true, old.preferenceRevision)
  const second = await mutation
  expect(await stale).toMatchObject({ entry: null, refreshSkipped: 'stale' })
  await vault.replace('third')
  expect(await service.refresh(true, second.preferenceRevision)).toMatchObject({
    entry: null,
    refreshSkipped: 'stale'
  })
  expect(calls).toBe(1)
  expect((await manualRefresh(service)).entry?.total).toBe(42.5)
})

it('serializes both orderings of hide and opt-in and persists only hidden/off', async () => {
  const { service, vault, restart } = setup(async () => Response.json(sample()))
  const first = await service.read()
  const enabled = await service.automatic(true, first.preferenceRevision)
  await expect(service.visibility(false, first.preferenceRevision)).rejects.toThrow('out of date')
  const hiding = service.visibility(false, enabled.preferenceRevision)
  const staleEnable = service.automatic(true, enabled.preferenceRevision)
  const hidden = await hiding
  await expect(staleEnable).rejects.toThrow('out of date')
  await expect(service.automatic(true, hidden.preferenceRevision)).rejects.toThrow('hidden')
  expect(await vault.read()).toEqual({ key: marker, automatic: false, hidden: true })
  const restored = restart()
  const snapshot = await restored.read()
  expect(snapshot).toMatchObject({ hidden: true, automatic: false })
  expect(await restored.visibility(true, snapshot.preferenceRevision)).toMatchObject({
    hidden: false,
    automatic: false
  })
  expect((await restored.refresh(false)).entry).toBeNull()
})

it('preserves a legacy hidden preference until explicitly shown, without reviving polling', async () => {
  const { service, vault, restart } = setup(async () => Response.json(sample()))
  vi.spyOn(vault, 'read')
    .mockResolvedValueOnce({ key: marker, automatic: true })
    .mockResolvedValueOnce({ key: marker, automatic: true })
  const hidden = await service.read('legacy-hidden')
  expect(hidden).toMatchObject({ hidden: true, automatic: false })
  await service.visibility(true, hidden.preferenceRevision)
  expect(await restart().read('legacy-hidden')).toMatchObject({ hidden: false, automatic: false })
})

it('drops old visibility on removal and ignores the legacy hint when no key remains', async () => {
  const { service, restart } = setup(async () => Response.json(sample()))
  const hidden = await service.read('legacy-hidden')
  await service.visibility(true, hidden.preferenceRevision)
  await changeKey(service, null)
  expect((await service.read('legacy-hidden')).hidden).toBe(false)
  const next = await changeKey(service, 'second')
  expect(next.hidden).toBe(false)
  await service.visibility(false, next.preferenceRevision)
  expect((await changeKey(service, 'third')).hidden).toBe(true)
  expect((await changeKey(service, null)).hidden).toBe(false)
  expect((await restart().read('legacy-hidden')).hidden).toBe(false)
})

it('keeps a replacement private when the original visibility cannot be read', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
  await service.read('legacy-hidden')
  const unavailable = await service.read('snapshot')
  expect(await service.replace('second', unavailable.preferenceRevision)).toMatchObject({
    hidden: true,
    automatic: false,
    configured: true
  })
})

it.each([true, false])(
  'reconciles an ambiguous hide (published=%s) and keeps polling paused',
  async (published) => {
    const { service, vault } = setup(async () => Response.json(sample()))
    const enabled = await setAutomatic(service, true)
    const write = vault.replace
    vi.spyOn(vault, 'replace').mockImplementationOnce(async (...args) => {
      if (published) {
        await write(...args)
      }
      throw new Error(marker)
    })
    await expect(service.visibility(false, enabled.preferenceRevision)).rejects.toThrow(
      'Secure storage failed'
    )
    const current = await service.read()
    expect(current).toMatchObject({
      hidden: published,
      automatic: !published,
      pendingVisibility: false,
      pendingAutomatic: false
    })
    expect(canPollKimi(current)).toBe(false)
    const saved = await service.visibility(false, current.preferenceRevision)
    expect(saved.pendingVisibility).toBeUndefined()
    expect(saved).toMatchObject({ hidden: true, automatic: false, pendingAutomatic: null })
  }
)

it('preserves a pending hide on replacement if the directory sync and readback both fail', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const visible = await service.read()
  const write = vault.replace
  vi.spyOn(vault, 'replace').mockImplementationOnce(async (...args) => {
    await write(...args)
    vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
    throw new Error('Directory sync failed')
  })
  await expect(service.visibility(false, visible.preferenceRevision)).rejects.toThrow(
    'Secure storage failed'
  )
  expect((await service.read('snapshot')).error).toBe('storage')
  const unavailable = await service.read('snapshot')
  expect(await service.replace('second', unavailable.preferenceRevision)).toMatchObject({
    hidden: true,
    automatic: false,
    configured: true
  })
  expect(await vault.read()).toEqual({ key: 'second', hidden: true, automatic: false })
})

it('retries the original show after a failed write and readback without enabling polling', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const hidden = await service.visibility(false, (await service.read()).preferenceRevision)
  vi.spyOn(vault, 'replace').mockImplementationOnce(async () => {
    vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
    throw new Error(marker)
  })
  await expect(service.visibility(true, hidden.preferenceRevision)).rejects.toThrow(
    'Secure storage failed'
  )
  const recovered = await service.read()
  expect(recovered).toMatchObject({ hidden: true, pendingVisibility: true })
  const saved = await service.visibility(true, recovered.preferenceRevision)
  expect(saved).toMatchObject({ hidden: false, automatic: false, pendingAutomatic: null })
  expect(saved.pendingVisibility).toBeUndefined()
})

it('reports a stale manual refresh only to the requesting window, then allows a retry', async () => {
  const { service } = setup(async () => Response.json(sample()))
  const first = await service.read()
  const hidden = await service.visibility(false, first.preferenceRevision)
  expect(await service.refresh(true, first.preferenceRevision)).toMatchObject({
    refreshSkipped: 'stale',
    entry: null
  })
  expect(await service.read('snapshot')).not.toHaveProperty('refreshSkipped')
  expect((await service.refresh(true, hidden.preferenceRevision)).entry?.total).toBe(42.5)
})

it('never makes the first query from shared refresh, even after restart or key replacement', async () => {
  let queries = 0
  const { service, restart } = setup(async () => Response.json(sample(++queries, 0, queries)))
  const first = await service.read()
  expect((await service.refresh('shared', first.preferenceRevision)).entry).toBeNull()
  expect((await manualRefresh(service)).entry?.total).toBe(1)
  expect((await service.refresh('shared', first.preferenceRevision)).entry?.total).toBe(2)
  const hidden = await service.visibility(false, first.preferenceRevision)
  await service.refresh('shared', hidden.preferenceRevision)
  await service.visibility(true, hidden.preferenceRevision)
  const restored = restart()
  await restored.refresh('shared', (await restored.read()).preferenceRevision)
  const next = await changeKey(service, 'second')
  await service.refresh('shared', next.preferenceRevision)
  expect(queries).toBe(2)
})

it('keeps notification reads independent of a flaky vault until an explicit probe', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error(marker))
  const failed = await service.read()
  expect(failed.error).toBe('storage')
  expect(await service.read('snapshot')).toEqual(failed)
  expect((await service.read()).configured).toBe(true)
})

it('keeps a key-change warning after consecutive failures until the active key is saved', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const write = vault.replace
  vi.spyOn(vault, 'replace')
    .mockImplementationOnce(async (key) => {
      await write(key)
      throw new Error('Directory sync failed')
    })
    .mockRejectedValueOnce(new Error(marker))
  expect((await changeKey(service, 'second')).keyChangeError).toBe('unconfirmed')
  expect(await changeKey(service, 'third')).toMatchObject({
    keyChangeError: 'different',
    keySaveUnconfirmed: true
  })
  expect(await setAutomatic(service, true)).toMatchObject({
    keyChangeError: 'different',
    keySaveUnconfirmed: false
  })
  expect(await service.read()).toMatchObject({
    keyChangeError: 'different',
    keySaveUnconfirmed: false
  })
  expect((await vault.read())?.key).toBe('second')
  expect((await changeKey(service, 'second')).keyChangeError).toBeUndefined()
})
