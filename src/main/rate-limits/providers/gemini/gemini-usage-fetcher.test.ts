import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  readGeminiCredentials: vi.fn(),
  readAuthJson: vi.fn(),
  saveGeminiCredentials: vi.fn(),
  loadProjectId: vi.fn(),
  tryRefreshTokenFromBundle: vi.fn()
}))

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mocks.fetch })
}))

vi.mock('./gemini-oauth-sources', () => ({
  readGeminiCredentials: mocks.readGeminiCredentials,
  readAuthJson: mocks.readAuthJson,
  saveGeminiCredentials: mocks.saveGeminiCredentials,
  loadProjectId: mocks.loadProjectId,
  tryRefreshTokenFromBundle: mocks.tryRefreshTokenFromBundle,
  requestSignal: (signal?: AbortSignal) => signal
}))

import { fetchGeminiRateLimits } from './gemini-usage-fetcher'

afterEach(() => {
  vi.clearAllMocks()
})

describe('fetchGeminiRateLimits', () => {
  it('refreshes the OAuth token and retries loadProjectId when it returns HTTP 401', async () => {
    mocks.readGeminiCredentials.mockResolvedValue({
      raw: '{"access_token":"revoked"}',
      credentials: {
        access_token: 'revoked',
        refresh_token: 'refresh-1',
        expiry_date: Date.now() + 60_000
      }
    })
    mocks.readAuthJson.mockResolvedValue(null)
    mocks.loadProjectId
      .mockRejectedValueOnce(new Error('loadCodeAssist HTTP 401'))
      .mockResolvedValueOnce('proj-123')
    mocks.tryRefreshTokenFromBundle.mockResolvedValue({
      accessToken: 'fresh-token',
      expiresIn: 3600
    })
    mocks.saveGeminiCredentials.mockResolvedValue(null)
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        buckets: [
          {
            modelId: 'gemini-2.5-pro',
            remainingFraction: 0.75,
            resetTime: '2026-12-28T00:00:00Z'
          }
        ]
      })
    })

    const result = await fetchGeminiRateLimits(true)

    expect(result.status).toBe('ok')
    expect(mocks.tryRefreshTokenFromBundle).toHaveBeenCalledTimes(1)
    expect(mocks.loadProjectId).toHaveBeenNthCalledWith(1, 'revoked', undefined)
    expect(mocks.loadProjectId).toHaveBeenNthCalledWith(2, 'fresh-token', undefined)
    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringContaining('retrieveUserQuota'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fresh-token' }),
        body: JSON.stringify({ project: 'proj-123' })
      })
    )
  })

  it('refreshes when oauth_creds.json has an empty access_token even if expiry_date is in the future', async () => {
    mocks.readGeminiCredentials.mockResolvedValue({
      raw: '{"access_token":""}',
      credentials: {
        access_token: '',
        refresh_token: 'refresh-2',
        expiry_date: Date.now() + 60_000
      }
    })
    mocks.readAuthJson.mockResolvedValue(null)
    mocks.tryRefreshTokenFromBundle.mockResolvedValue({
      accessToken: 'fresh-token-2',
      expiresIn: 3600
    })
    mocks.saveGeminiCredentials.mockResolvedValue(null)
    mocks.loadProjectId.mockResolvedValue('proj-456')
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        buckets: [
          {
            modelId: 'gemini-2.5-pro',
            remainingFraction: 0.5,
            resetTime: '2026-12-28T00:00:00Z'
          }
        ]
      })
    })

    const result = await fetchGeminiRateLimits(true)

    expect(result.status).toBe('ok')
    expect(mocks.tryRefreshTokenFromBundle).toHaveBeenCalledTimes(1)
    expect(mocks.loadProjectId).toHaveBeenCalledWith('fresh-token-2', undefined)
  })
})
