import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { artifactRequest } from './artifact-cloud-request'

describe('artifactRequest', () => {
  afterEach(() => setMainHttpClient(null))

  it("goes through the app's session fetch", async () => {
    const sessionFetch = vi.fn(async () => new Response(JSON.stringify({ id: 'a1' })))
    setMainHttpClient({ fetch: sessionFetch, proxySession: () => null })
    await expect(artifactRequest('https://api.example', 'token-1', '/a1')).resolves.toEqual({
      id: 'a1'
    })
    expect(sessionFetch).toHaveBeenCalledWith(
      'https://api.example/v1/artifacts/a1',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    )
  })
})
