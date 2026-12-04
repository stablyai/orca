import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-paths'
import { ConnectorCloud } from './connector-cloud'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

it('releases an idle connector after setup is refused while hello is retrying', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'slack-failed-setup-'))
  vi.useFakeTimers()
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const deadline = new AbortController()
    setTimeout(() => deadline.abort(), ms)
    return deadline.signal
  })
  try {
    const seam = fakeSeam()
    const machine = fakeMachine(() => seam)
    machine.wanted = false
    let helloRequests = 0
    const cloud = new ConnectorCloud({
      userDataPath: profile,
      machine,
      origin: 'https://connector.example.test',
      account: () => 'owner',
      isFenced: () => false,
      mintFor: () => async () => ({
        ok: true,
        value: { connectorToken: 'seeded-token', expiresAt: Date.now() + 120_000 }
      }),
      fetchImpl: async (url) => {
        if (String(url).endsWith(CONNECTOR_PATHS.hello)) {
          helloRequests++
          return Response.json({ error: 'unavailable' }, { status: 503 })
        }
        return Response.json({ error: 'grant_expired' }, { status: 400 })
      }
    })
    cloud.connect()

    const result = cloud.withConnection(() => cloud.call('/seeded-setup', {}, z.unknown()), {
      temporary: true
    })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toMatchObject({ ok: false, error: 'grant_expired' })
    expect(helloRequests).toBeGreaterThan(0)
    const atRelease = helloRequests
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(helloRequests).toBe(atRelease)
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
    rmSync(profile, { recursive: true, force: true })
  }
})
