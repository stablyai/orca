import { beforeEach, describe, expect, it, vi } from 'vitest'

const { readWorkspaceLoginMock, refreshLinearLoginMock, refreshLinearLoginIfDueMock } = vi.hoisted(
  () => ({
    readWorkspaceLoginMock: vi.fn(),
    refreshLinearLoginMock: vi.fn(),
    refreshLinearLoginIfDueMock: vi.fn()
  })
)

vi.mock('./linear-login-store', () => ({
  clearWorkspaceLogin: vi.fn(),
  readWorkspaceLogin: readWorkspaceLoginMock
}))

vi.mock('./linear-login-refresh', () => ({
  refreshLinearLogin: refreshLinearLoginMock,
  refreshLinearLoginIfDue: refreshLinearLoginIfDueMock
}))

vi.mock('./linear-credential-paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./linear-credential-paths')>()),
  getWorkspaceTokenPath: (workspaceId: string) => `/nonexistent/linear/${workspaceId}.token`
}))

import { loadCredential } from './linear-token-store'

describe('loadCredential OAuth reauthorize', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('throws a non-auth transient error when forced refresh reports offline', async () => {
    readWorkspaceLoginMock.mockResolvedValue({
      accessToken: 'expired-token',
      refreshToken: 'valid-refresh',
      expiresAt: Date.now() - 60_000,
      clientId: 'client-1'
    })
    refreshLinearLoginMock.mockResolvedValue('offline')

    const credential = await loadCredential('ws-1')
    expect(credential).not.toBeNull()
    if (!credential || 'apiKey' in credential) {
      throw new Error('expected OAuth credential')
    }

    await expect(credential.reauthorize()).rejects.toThrow(/temporarily unavailable/i)
    expect(refreshLinearLoginMock).toHaveBeenCalledWith('ws-1', undefined, true)
  })

  it('uses a fresh token saved during an offline refresh instead of throwing', async () => {
    readWorkspaceLoginMock
      .mockResolvedValueOnce({
        accessToken: 'expired-token',
        refreshToken: 'valid-refresh',
        expiresAt: Date.now() - 60_000,
        clientId: 'client-1'
      })
      .mockResolvedValueOnce({
        accessToken: 'expired-token',
        refreshToken: 'valid-refresh',
        expiresAt: Date.now() - 60_000,
        clientId: 'client-1'
      })
      .mockResolvedValueOnce({
        accessToken: 'relogged-in-token',
        refreshToken: 'new-refresh',
        expiresAt: Date.now() + 3_600_000,
        clientId: 'client-1'
      })
    refreshLinearLoginMock.mockResolvedValue('offline')

    const credential = await loadCredential('ws-1')
    expect(credential).not.toBeNull()
    if (!credential || 'apiKey' in credential) {
      throw new Error('expected OAuth credential')
    }

    await expect(credential.reauthorize()).resolves.toBe('Bearer relogged-in-token')
  })

  it('returns null when forced refresh reports ended so callers treat the grant as revoked', async () => {
    readWorkspaceLoginMock
      .mockResolvedValueOnce({
        accessToken: 'expired-token',
        refreshToken: 'revoked-refresh',
        expiresAt: Date.now() - 60_000,
        clientId: 'client-1'
      })
      .mockResolvedValueOnce({
        accessToken: 'expired-token',
        refreshToken: 'revoked-refresh',
        expiresAt: Date.now() - 60_000,
        clientId: 'client-1'
      })
      .mockResolvedValueOnce(null)
    refreshLinearLoginMock.mockResolvedValue('ended')

    const credential = await loadCredential('ws-1')
    expect(credential).not.toBeNull()
    if (!credential || 'apiKey' in credential) {
      throw new Error('expected OAuth credential')
    }

    await expect(credential.reauthorize()).resolves.toBeNull()
  })
})
