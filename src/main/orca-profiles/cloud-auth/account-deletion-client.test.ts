import { describe, expect, it, vi } from 'vitest'
import { isOrcaAccountSelfDeleteAvailable } from '../../../shared/orca-profiles/account-deletion'
import {
  AccountDeletionRequestError,
  fetchOrcaAccountDeletionPreview,
  normalizeAccountDeletionPreview,
  startOrcaAccountDeletion
} from './account-deletion-client'

const CONFIG = { apiBaseUrl: 'https://login.onorca.dev' }
const SESSION = { accessToken: 'access-tok-1', refreshToken: 'refresh-tok-secret' }

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('account-deletion-client', () => {
  it('fetches preview with bearer auth and no redirects, matching the auth server schema', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        email: 'jane@example.com',
        blocked: false,
        blockerReason: null,
        teams: [],
        deletes: {
          sharedArtifacts: 12,
          personalSkillsAndBots: 4,
          botCloudConnections: true,
          relayPairings: true,
          cloudLoginsAndSettings: true
        }
      })
    )

    const preview = await fetchOrcaAccountDeletionPreview(CONFIG, SESSION, fetchMock)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://login.onorca.dev/v1/desktop/account/deletion')
    expect(init?.method).toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toEqual({ authorization: 'Bearer access-tok-1' })
    expect(preview).toEqual({
      email: 'jane@example.com',
      blocked: false,
      blockerReason: null,
      teams: [],
      deletes: {
        sharedArtifacts: 12,
        personalSkillsAndBots: 4,
        botCloudConnections: true,
        relayPairings: true,
        cloudLoginsAndSettings: true
      }
    })
  })

  it('parses server team blockers without orgId, including nullable team names', async () => {
    // Matches orca-cloud apps/auth/src/http/account-deletion-routes.ts preview schema.
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        email: 'jane@example.com',
        blocked: true,
        blockerReason: 'team',
        teams: [
          { name: 'Acme', role: 'member' },
          { name: null, role: 'owner' }
        ],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
      })
    )

    const preview = await fetchOrcaAccountDeletionPreview(CONFIG, SESSION, fetchMock)

    expect(preview).toEqual({
      email: 'jane@example.com',
      blocked: true,
      blockerReason: 'team',
      teams: [
        { name: 'Acme', role: 'member' },
        { name: null, role: 'owner' }
      ],
      deletes: {
        sharedArtifacts: 0,
        personalSkillsAndBots: 0,
        botCloudConnections: false,
        relayPairings: false,
        cloudLoginsAndSettings: false
      }
    })
  })

  it('fails closed on non-empty teams, unknown blocker reasons, and unknown team roles', () => {
    const teamBlocked = normalizeAccountDeletionPreview({
      email: 'jane@example.com',
      blocked: false,
      blockerReason: null,
      teams: [{ name: 'Acme', role: 'admin' }],
      deletes: {}
    })
    expect(teamBlocked.blocked).toBe(true)
    expect(teamBlocked.blockerReason).toBe('team')
    expect(teamBlocked.teams).toEqual([{ name: 'Acme', role: 'member' }])

    const unknownBlocker = normalizeAccountDeletionPreview({
      email: 'jane@example.com',
      blocked: true,
      blockerReason: 'unexpected_future_code',
      teams: [],
      deletes: {}
    })
    expect(unknownBlocker.blocked).toBe(true)
    expect(unknownBlocker.blockerReason).toBe('catch_all')
  })

  it('posts trimmed email with the main-process refreshToken and parses deleting and started_with_problem', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(202, { status: 'deleting' }))

    const result = await startOrcaAccountDeletion(
      CONFIG,
      SESSION,
      '  jane@example.com  ',
      fetchMock
    )

    expect(result).toEqual({ status: 'deleting' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://login.onorca.dev/v1/desktop/account/deletion')
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      authorization: 'Bearer access-tok-1'
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'jane@example.com',
      refreshToken: 'refresh-tok-secret'
    })

    const problemFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(202, { status: 'started_with_problem' })
    )
    await expect(
      startOrcaAccountDeletion(CONFIG, SESSION, 'jane@example.com', problemFetch)
    ).resolves.toEqual({ status: 'started_with_problem' })
  })

  it('preserves 409 blocked errorCode and blockerReason without treating non-JSON errors as typed codes', async () => {
    const blockedFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(409, { error: 'blocked', blockerReason: 'team' })
    )
    await expect(
      startOrcaAccountDeletion(CONFIG, SESSION, 'jane@example.com', blockedFetch)
    ).rejects.toMatchObject({
      statusCode: 409,
      errorCode: 'blocked',
      blockerReason: 'team'
    })

    const htmlErrorFetch = vi.fn<typeof fetch>(
      async () =>
        new Response('<html>502</html>', { status: 502, headers: { 'content-type': 'text/html' } })
    )
    const err = await startOrcaAccountDeletion(
      CONFIG,
      SESSION,
      'jane@example.com',
      htmlErrorFetch
    ).catch((error: unknown) => error)
    expect(err).toBeInstanceOf(AccountDeletionRequestError)
    if (err instanceof AccountDeletionRequestError) {
      expect(err.statusCode).toBe(502)
      expect(err.errorCode).toBeUndefined()
    }
  })

  it('gates self-delete visibility solely on connected state and the account.selfDelete capability flag', () => {
    const base = {
      activeProfileId: 'local-default',
      configured: true,
      persistence: 'encrypted' as const
    }
    expect(
      isOrcaAccountSelfDeleteAvailable({
        ...base,
        state: 'connected',
        capabilities: { flags: { 'account.selfDelete': true }, refreshedAt: 1 }
      })
    ).toBe(true)
    expect(
      isOrcaAccountSelfDeleteAvailable({
        ...base,
        state: 'connected',
        capabilities: { flags: { billing: true }, refreshedAt: 1 }
      })
    ).toBe(false)
    expect(
      isOrcaAccountSelfDeleteAvailable({
        ...base,
        state: 'connected',
        capabilities: { flags: { 'account.selfDelete': false }, refreshedAt: 1 }
      })
    ).toBe(false)
    expect(
      isOrcaAccountSelfDeleteAvailable({
        ...base,
        state: 'local',
        capabilities: { flags: { 'account.selfDelete': true }, refreshedAt: 1 }
      })
    ).toBe(false)
    expect(
      isOrcaAccountSelfDeleteAvailable({
        ...base,
        state: 'reconnect-required',
        capabilities: { flags: { 'account.selfDelete': true }, refreshedAt: 1 }
      })
    ).toBe(false)
    expect(isOrcaAccountSelfDeleteAvailable(null)).toBe(false)
  })
})
