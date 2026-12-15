import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TopoManagedPolicyLoadState } from '../../../shared/topo-profiles/topo-managed-policy'
import type { TopoCloudSessionExchangeResponse } from './profile-cloud-session-exchange'

const { policy, revoke } = vi.hoisted(() => {
  const holder: { state: TopoManagedPolicyLoadState } = { state: { status: 'none' } }
  return { policy: holder, revoke: vi.fn(async () => {}) }
})

vi.mock('../managed-policy/managed-policy-state', () => ({
  getManagedPolicyState: () => policy.state
}))
vi.mock('../cloud-auth/profile-cloud-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revokeTopoCloudSession: revoke
}))

import { getTopoCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { beginCloudConnectAttempt } from '../cloud-auth/profile-cloud-connect-attempts'
import { commitExchangedCloudSession } from './profile-cloud-session-commit'

const exchange: TopoCloudSessionExchangeResponse = {
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresAt: 4_000_000_000_000,
  organizations: [],
  capabilities: { flags: {}, refreshedAt: 1 },
  cloud: { userId: 'user-b', cloudProfileId: 'cp-b', email: 'b@example.test', linkedAt: 1 }
}

function commitUnder(state: TopoManagedPolicyLoadState) {
  policy.state = state
  const configState = getTopoCloudAuthConfig(
    { TOPO_CLOUD_API_URL: 'http://127.0.0.1:9', TOPO_CLOUD_CLIENT_ID: 'client' },
    false,
    false
  )
  if (!configState.configured) {
    throw new Error('expected a configured Topo Cloud')
  }
  return commitExchangedCloudSession({
    config: configState.config,
    profileId: 'p1',
    userDataPath: '/nonexistent-user-data',
    attempt: beginCloudConnectAttempt(),
    exchange
  })
}

describe('organization-policy refusals at commit', () => {
  beforeEach(() => revoke.mockClear())

  it('refuses an invalid policy with the same English, its code and the policy error', async () => {
    const error = 'Invalid allowedOrgIds value in managed policy.'
    await expect(
      commitUnder({ status: 'invalid', source: 'dev-override', error })
    ).resolves.toEqual({
      status: 'refused',
      error: `This device has an invalid organization policy (${error}). Contact your IT administrator.`,
      errorCode: 'topoAccountOrgPolicyInvalid',
      errorParams: { error }
    })
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
  })

  it('refuses an account outside the approved organizations with the same English and its code', async () => {
    await expect(
      commitUnder({
        status: 'active',
        policy: {
          requireSignIn: true,
          allowedOrgIds: ['org-approved'],
          offlineGraceHours: 72,
          source: 'dev-override'
        }
      })
    ).resolves.toEqual({
      status: 'refused',
      error:
        'This device is managed by your organization. Sign in with an account belonging to an approved organization.',
      errorCode: 'topoAccountOrgNotApproved'
    })
  })
})
