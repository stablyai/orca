import { expect, it, vi } from 'vitest'
import type { CloudSessionCommitGuards } from './cloud-session/profile-cloud-session-commit'

const cloud = vi.hoisted(() => ({
  connectCurrentOrcaProfile: vi.fn(),
  createCloudLinkedOrcaProfile: vi.fn(),
  getCurrentOrcaProfileAuthStatus: vi.fn(),
  refreshCurrentOrcaProfileAuth: vi.fn(),
  selectCurrentOrcaProfileOrg: vi.fn(),
  signOutCurrentOrcaProfile: vi.fn()
}))

vi.mock('./cloud-auth/profile-cloud-service', () => cloud)
vi.mock('./cloud-auth/profile-cloud-capability-refresh', () => ({
  refreshCurrentOrcaProfileAuth: cloud.refreshCurrentOrcaProfileAuth
}))
vi.mock('./cloud-auth/profile-cloud-code-sign-in', () => ({
  signInCurrentOrcaProfileWithCode: vi.fn()
}))

import { OrcaAccountService } from './orca-account-service'

const toB = { profileId: 'profile-1', nextUserId: 'user-b', currentUserId: 'user-a' }

function service(): OrcaAccountService {
  return new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => '/user-data',
    accountBoundLinks: {
      profileId: () => 'profile-1',
      // A bot connector made under user-a holds the account, so a switch to anyone else is refused.
      refusal: (nextUserId) =>
        nextUserId === 'user-a' ? null : 'Remove these connectors first: Helper.'
    }
  })
}

it("marks a sign-in the links refused, so the window says why it didn't switch", async () => {
  const auth = { activeProfileId: 'profile-1' }
  cloud.connectCurrentOrcaProfile.mockImplementation(
    async (_path: string, _open: unknown, mayCommit: CloudSessionCommitGuards['mayCommit']) => ({
      status: 'failed',
      auth,
      error: mayCommit?.(toB)
    })
  )
  await expect(service().connect()).resolves.toEqual({
    status: 'failed',
    auth,
    error: 'Remove these connectors first: Helper.',
    accountSwitchRefused: true
  })
  // Any other failure is left as it was.
  cloud.connectCurrentOrcaProfile.mockResolvedValue({ status: 'failed', auth, error: 'offline' })
  await expect(service().connect()).resolves.toEqual({ status: 'failed', auth, error: 'offline' })
})
