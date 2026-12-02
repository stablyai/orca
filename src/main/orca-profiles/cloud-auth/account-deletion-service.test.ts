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
  commitCloudSessionRotation: () => state.session,
  signOutRevokedCloudSession: () => {
    state.session = null
    return true
  }
}))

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
  })

  it('maps preview 200, 429 rate-limited, and missing session reconnect-required', async () => {
    const okFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(200, {
        email: 'jane@example.com',
        blocked: true,
        blockerReason: 'team_membership',
        teams: [{ orgId: 'org_1', name: 'Acme', role: 'owner' }],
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
        blockerReason: 'team_membership',
        teams: [{ orgId: 'org_1', name: 'Acme', role: 'owner' }],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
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

  it('attaches stored refreshToken and maps blocked, already_frozen, rate_limited, deleting, started_with_problem, invalid_grant, account switch, and lost responses', async () => {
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

    const blockedFetch = vi.fn<typeof fetch>(async () =>
      jsonReply(409, { error: 'blocked', blockerReason: 'team_membership' })
    )
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_1', blockedFetch)
    ).resolves.toEqual({ status: 'blocked', blockerReason: 'team_membership' })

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

    const switchedFetch = vi.fn<typeof fetch>(async () => jsonReply(202, { status: 'deleting' }))
    await expect(
      startCurrentOrcaAccountDeletion('/tmp/orca', 'jane@example.com', 'usr_other', switchedFetch)
    ).resolves.toEqual({
      status: 'failed',
      error: 'reconnect_required',
      errorCode: 'reconnect_required'
    })
    expect(switchedFetch).not.toHaveBeenCalled()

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
  })
})
