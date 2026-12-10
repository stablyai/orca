import { expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { createPostHogClient, loadPostHogSdk, waitForCaptureEnqueue } from './posthog-transport'

it('settles an already queued batch after Privacy mode turns on without retrying the transport', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  setMainHttpClient({ fetch, proxySession: () => null })
  await loadPostHogSdk()
  let privateMode = false
  const client = createPostHogClient('fixture', { effective: 'enabled' }, () => privateMode)
  try {
    const uuid = '019b7c93-4964-7b93-890d-2fdf6087386c'
    const queued = waitForCaptureEnqueue(client, 'app_opened', uuid)
    client.capture({ distinctId: 'test', event: 'app_opened', uuid })
    expect(await queued).toBe(true)

    privateMode = true
    await expect(client.flush()).resolves.toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    await client.shutdown()
    setMainHttpClient(null)
  }
})
