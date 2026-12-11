import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'
import { loadProxyCaBundle } from './proxy-ca-bundle'

vi.mock('./proxy-ca-bundle', () => ({ loadProxyCaBundle: vi.fn() }))

describe('fetchWithNodeEnvProxy proxy CA loading', () => {
  it('rejects on abort while the proxy CA bundle is still loading', async () => {
    vi.mocked(loadProxyCaBundle).mockReturnValue(new Promise(() => {}))
    const controller = new AbortController()
    const pending = fetchWithNodeEnvProxy(
      'https://example.test/',
      { signal: controller.signal },
      { HTTPS_PROXY: 'http://127.0.0.1:9' },
      { proxyCaPath: join(process.cwd(), 'never-read-ca.pem') }
    )
    await vi.waitFor(() => expect(loadProxyCaBundle).toHaveBeenCalled())
    controller.abort()

    const outcome = await Promise.race([
      pending.then(
        () => 'resolved',
        (error: Error) => error.name
      ),
      new Promise((resolve) => setTimeout(() => resolve('still pending'), 100))
    ])
    expect(outcome).toBe('AbortError')
  })
})
