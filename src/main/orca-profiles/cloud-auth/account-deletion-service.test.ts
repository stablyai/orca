import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const state = vi.hoisted(
  (): {
    session: OrcaCloudSession | null
    profile: OrcaProfileSummary | null
  } => ({
    session: null,
    profile: null
  })
)

vi.mock('../profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({
    profile: state.profile,
    index: { schemaVersion: 1, activeProfileId: state.profile?.id ?? 'p1', profiles: [] }
  })
}))

vi.mock('../cloud-session/profile-cloud-session-owner', () => ({
  readCloudSession: () =>
    state.session ? { status: 'found', session: state.session } : { status: 'missing' },
  takeCloudSessionTicket: () => 1,
  commitCloudSessionRotation: () =>
    state.session ? { session: state.session, persistence: 'encrypted' as const } : null,
  signOutRevokedCloudSession: () => {
    state.session = null
    return true
  }
}))

import { setMainHttpClient } from '../../network/http-client'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  previewCurrentOrcaAccountDeletion,
  startCurrentOrcaAccountDeletion
} from './account-deletion-service'

const FIXED_NOW_MS = 1_700_000_000_000

function jsonReply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('account-deletion-service', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    installFakeAppEnvironment({ isPackaged: () => true })
    state.profile = {
      id: 'local-default',
      name: 'Personal',
      avatar: { kind: 'initials', initials: 'J', color: 'neutral' },
      kind: 'cloud-linked',
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
      cloud: {
        cloudProfileId: 'prof_1',
        userId: 'usr_1',
        email: 'jane@example.com',
        linkedAt: 1
      }
    }
    state.session = {
      accessToken: 'access-live',
      refreshToken: 'refresh-stored-in-main',
      expiresAt: FIXED_NOW_MS + 3_600_000,
      capabilities: { flags: { 'account.selfDelete': true }, refreshedAt: FIXED_NOW_MS },
      identity: { userId: 'usr_1', cloudProfileId: 'prof_1' }
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    installFakeAppEnvironment()
    setMainHttpClient(null)
  })

  it("sends preview and start through the app's session fetch by default", async () => {
    const sessionFetch = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? jsonReply(202, { status: 'deleting' }) : jsonReply(429, {})
    )
    setMainHttpClient({ fetch: sessionFetch, proxySession: () => null })
    await expect(previewCurrentOrcaAccountDeletion('/tmp/orca')).resolves.toEqual({
      status: 'rate-limited'
    })
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1')
    ).resolves.toEqual({ status: 'deleting' })
    expect(sessionFetch.mock.calls.map(([url, init]) => [url, init?.credentials])).toEqual([
      [expect.stringContaining('/v1/desktop/account/deletion'), 'omit'],
      [expect.stringContaining('/v1/desktop/account/deletion'), 'omit']
    ])
  })

  it('maps preview 200 (server team blocker shape), 429 rate-limited, and missing session reconnect-required', async () => {
    const okFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(200, {
        email: 'jane@example.com',
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'owner' }],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
      })
    )
    await expect(previewCurrentOrcaAccountDeletion('/tmp/orca', okFetch)).resolves.toEqual({
      status: 'ok',
      preview: {
        email: 'jane@example.com',
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'owner' }]
      }
    })

    const limitedFetch = vi.fn<typeof fetch>(async () => jsonReply(429, { error: 'rate_limited' }))
    await expect(previewCurrentOrcaAccountDeletion('/tmp/orca', limitedFetch)).resolves.toEqual({
      status: 'rate-limited'
    })

    state.session = null
    await expect(previewCurrentOrcaAccountDeletion('/tmp/orca', okFetch)).resolves.toEqual({
      status: 'reconnect-required'
    })
  })

  it('attaches stored refreshToken and maps 202 deleting and started_with_problem', async () => {
    const deletingFetch = vi.fn<typeof fetch>(async () => jsonReply(202, { status: 'deleting' }))
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', deletingFetch)
    ).resolves.toEqual({ status: 'deleting' })
    expect(JSON.parse(String(deletingFetch.mock.calls[0][1]?.body))).toEqual({
      email: 'jane@example.com',
      refreshToken: 'refresh-stored-in-main'
    })

    const problemFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(202, { status: 'started_with_problem' })
    )
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', problemFetch)
    ).resolves.toEqual({ status: 'started_with_problem' })
  })

  it('maps 409 blocked, 409 already_frozen, and 401 invalid_grant without refresh retry', async () => {
    const blockedFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(409, { error: 'blocked', blockerReason: 'team' })
    )
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', blockedFetch)
    ).resolves.toEqual({ status: 'blocked', blockerReason: 'team' })

    const frozenFetch = vi.fn<typeof fetch>(async () => jsonReply(409, { error: 'already_frozen' }))
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', frozenFetch)
    ).resolves.toEqual({
      status: 'failed',
      error: 'already_frozen',
      errorCode: 'already_frozen'
    })

    const invalidGrantFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(401, { error: 'invalid_grant' })
    )
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', invalidGrantFetch)
    ).resolves.toEqual({
      status: 'failed',
      error: 'invalid_grant',
      errorCode: 'invalid_grant'
    })
    // invalid_grant must not trigger a second POST via refresh retry.
    expect(invalidGrantFetch).toHaveBeenCalledTimes(1)
  })

  it('refuses without posting when the active profile or session switches accounts after confirmation', async () => {
    state.profile = {
      ...state.profile!,
      cloud: {
        cloudProfileId: 'prof_2',
        userId: 'usr_2',
        email: 'other@example.com',
        linkedAt: 2
      }
    }
    state.session = {
      ...state.session!,
      identity: { userId: 'usr_2', cloudProfileId: 'prof_2' }
    }

    const fetchMock = vi.fn<typeof fetch>(async () => jsonReply(202, { status: 'deleting' }))
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', fetchMock)
    ).resolves.toEqual({
      status: 'failed',
      error: 'reconnect_required',
      errorCode: 'reconnect_required'
    })
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', '   ', fetchMock)
    ).resolves.toEqual({
      status: 'failed',
      error: 'reconnect_required',
      errorCode: 'reconnect_required'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('treats dropped responses and infrastructure 5xx as unknown_outcome while keeping auth upstream_error distinct', async () => {
    const droppedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('network_timeout')
    })
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', droppedFetch)
    ).resolves.toEqual({
      status: 'failed',
      error: 'network_timeout',
      errorCode: 'unknown_outcome'
    })

    const infra502Fetch = vi.fn<typeof fetch>(
      async () =>
        new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' }
        })
    )
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', infra502Fetch)
    ).resolves.toEqual({
      status: 'failed',
      error: 'orca_cloud_request_failed_502',
      errorCode: 'unknown_outcome'
    })

    const authUpstreamErrorFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(502, { error: 'upstream_error' })
    )
    await expect(
      startCurrentOrcaAccountDeletion(
        '/tmp/orca',
        'jane@example.com',
        'usr_1',
        authUpstreamErrorFetch
      )
    ).resolves.toEqual({
      status: 'failed',
      error: 'upstream_error',
      errorCode: 'upstream_error'
    })
  })
})
