import { expect, it, vi } from 'vitest'
import { marker, sample, setAutomatic, setup } from './balance-service-fixture'

function waitingForProxy(immediateRequests = 0) {
  const waiting = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  let dispatched = 0
  const fixture = setup(async (_url, init) => {
    if (dispatched >= immediateRequests) {
      waiting.resolve()
      await ready.promise
    }
    init?.beforeSend?.()
    dispatched++
    return Response.json(sample())
  })
  return {
    ...fixture,
    waiting: waiting.promise,
    release: ready.resolve,
    dispatched: () => dispatched
  }
}

it.each(['visibility', 'automatic'] as const)(
  'revokes an unsent poll when %s is turned off, even if re-enabled before dispatch',
  async (preference) => {
    const { service, waiting, release, dispatched } = waitingForProxy()
    const enabled = await setAutomatic(service, true)
    const poll = service.refresh(false)
    await waiting
    const joined = service.refresh(true, enabled.preferenceRevision)
    const stopped = await service[preference](false, enabled.preferenceRevision)
    if (stopped.hidden) {
      await service.visibility(true, stopped.preferenceRevision)
    }
    await setAutomatic(service, true)
    release()
    expect(await poll).toMatchObject({ error: null, entry: null })
    expect((await joined).refreshSkipped).toBe('stale')
    expect(dispatched()).toBe(0)
    expect((await service.refresh(false)).entry?.total).toBe(42.5)
    expect(dispatched()).toBe(1)
  }
)

it('cancels a shared refresh waiting for the proxy when the meter is hidden', async () => {
  const { service, waiting, release, dispatched } = waitingForProxy(1)
  const { preferenceRevision } = await service.read()
  await service.refresh(true, preferenceRevision)
  const shared = service.refresh('shared', preferenceRevision)
  await waiting
  await service.visibility(false, preferenceRevision)
  release()
  expect(await shared).toMatchObject({ hidden: true, error: null })
  expect(dispatched()).toBe(1)
})

it('keeps unsent polling paused after an unconfirmed opt-out', async () => {
  const { service, vault, waiting, release, dispatched } = waitingForProxy()
  const enabled = await setAutomatic(service, true)
  const poll = service.refresh(false)
  await waiting
  vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error('not writable'))
  await expect(service.automatic(false, enabled.preferenceRevision)).rejects.toThrow(
    'Secure storage failed'
  )
  release()
  expect(await poll).toMatchObject({ pendingAutomatic: false, error: null })
  expect(dispatched()).toBe(0)
})

it('preserves a dedicated manual refresh when automatic polling stops', async () => {
  const { service, waiting, release, dispatched } = waitingForProxy()
  const enabled = await setAutomatic(service, true)
  const manual = service.refresh(true, enabled.preferenceRevision)
  await waiting
  await service.automatic(false, enabled.preferenceRevision)
  release()
  expect(await manual).toMatchObject({ automatic: false, entry: { total: 42.5 } })
  expect(dispatched()).toBe(1)
})

it('still honors a response sent before polling was disabled', async () => {
  const sent = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const { service } = setup(async (_url, init) => {
    init?.beforeSend?.()
    sent.resolve()
    return response.promise
  })
  const enabled = await setAutomatic(service, true)
  const poll = service.refresh(false)
  await sent.promise
  await service.automatic(false, enabled.preferenceRevision)
  response.resolve(Response.json(sample()))
  expect(await poll).toMatchObject({ automatic: false, entry: { total: 42.5 } })
})

it('never removes a replacement queued ahead of an old window’s removal', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const old = await service.read()
  const replacement = service.replace('second')
  const removal = service.replace(null, old.preferenceRevision)
  const current = await replacement
  expect(await removal).toMatchObject({ removalSkipped: 'stale', configured: true })
  expect((await vault.read())?.key).toBe('second')
  expect(await service.read('snapshot')).toEqual(current)
  expect(await service.replace(null, current.preferenceRevision)).toMatchObject({
    configured: false
  })
  expect(await vault.read()).toBeNull()
})

it('checks the vault before removal even without a prior notification', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const old = await service.read()
  await vault.replace('other')
  expect((await service.replace(null, old.preferenceRevision)).removalSkipped).toBe('stale')
  expect((await vault.read())?.key).toBe('other')
})

it('allows explicit removal during a persistent keychain outage with a current revision', async () => {
  const { service, vault } = setup(async () => Response.json(sample()))
  const old = await service.read()
  const read = vault.read
  vi.spyOn(vault, 'read').mockRejectedValue(new Error('locked'))
  const stale = await service.replace(null, old.preferenceRevision)
  expect(stale).toMatchObject({ error: 'storage', removalSkipped: 'stale' })
  expect((await read())?.key).toBe(marker)
  await service.replace(null, stale.preferenceRevision)
  expect(await read()).toBeNull()
})
