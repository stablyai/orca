import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import * as network from '../network/main-session-fetch'
import { initializeActiveTeamProfile } from './cloud-auth/active-team-capabilities'
import {
  linkOrcaProfileToCloud,
  unlinkOrcaProfileFromCloud
} from './cloud-auth/profile-cloud-index'
import {
  signInCloudSession,
  signOutCloudSession
} from './cloud-session/profile-cloud-session-owner'
import {
  getMobileAccessPolicy,
  verifyMobileAccessProof,
  onMobileAccessPolicyChanged
} from './mobile-access'
import {
  createLocalOrcaProfile,
  setActiveOrcaProfile,
  ensureActiveOrcaProfile
} from './profile-index-store'

const NOW = 1_800_000_000_000
let root: string
let profileId: string
const cloud = { userId: 'host', cloudProfileId: 'cp', email: 'host@example.test', linkedAt: 1 }
function authorize(
  mode: 'requireSignIn' | 'disabled' | 'unrestricted' | undefined,
  orgId = 'org_a'
) {
  const capabilities: OrcaCloudCapabilities = {
    flags: { team_settings: true },
    teamPolicy: {
      orgIds: [orgId],
      mobileAccess: mode,
      mobileAccessOrgIds: !mode || mode === 'unrestricted' ? undefined : [orgId]
    },
    refreshedAt: NOW,
    refreshedAtSource: 'server'
  }
  signInCloudSession(profileId, root, {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW + 600_000,
    cloud,
    capabilities,
    organizations: []
  })
  linkOrcaProfileToCloud(profileId, cloud, root, capabilities)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  root = mkdtempSync(join(tmpdir(), 'orca-mobile-policy-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (cipher) => cipher.toString(),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  })
  vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
  vi.stubEnv('ORCA_CLOUD_API_URL', 'https://login.example.test')
  const { profile } = ensureActiveOrcaProfile(root)
  profileId = profile.id
  initializeActiveTeamProfile(root, profile)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('does not turn a managed profile back into an unrestricted one by signing out or switching organizations', () => {
  expect(getMobileAccessPolicy().mode).toBe('unrestricted')
  authorize('requireSignIn')
  expect(getMobileAccessPolicy()).toEqual({ mode: 'requireSignIn', orgIds: ['org_a'] })
  signOutCloudSession(profileId, root)
  unlinkOrcaProfileFromCloud(profileId, root)
  initializeActiveTeamProfile(root, ensureActiveOrcaProfile(root).profile)
  expect(getMobileAccessPolicy().mode).toBe('disabled')
  authorize('unrestricted', 'org_b')
  expect(getMobileAccessPolicy().mode).toBe('disabled')
  authorize('unrestricted')
  expect(getMobileAccessPolicy().mode).toBe('unrestricted')
})

it('rejects an unrelated org at handshake and during active lease renewal', async () => {
  authorize('requireSignIn')
  let phoneOrg = 'other'
  const expiresAt = NOW + 90_000
  vi.spyOn(network, 'mainSessionFetch').mockImplementation(async (url) =>
    Response.json(
      String(url).endsWith('/proof')
        ? { userId: 'host', proof: 'host-proof', orgIds: ['org_a', 'other'], expiresAt }
        : { userId: 'phone', lease: 'lease', orgIds: [phoneOrg], expiresAt }
    )
  )
  expect(await verifyMobileAccessProof('phone-proof', 'challenge')).toBeNull()
  phoneOrg = 'org_a'
  const grant = await verifyMobileAccessProof('phone-proof', 'challenge')
  expect(grant?.mobileHostProof).toBe('host-proof')
  expect(await grant?.revalidate()).toBe(true)
  phoneOrg = 'other'
  expect(await grant?.revalidate()).toBe(false)
})

it('keeps a disabled host closed across missing policy, profile switch and relaunch', async () => {
  authorize('disabled')
  const revoke = vi.fn()
  const stop = onMobileAccessPolicyChanged(revoke)
  try {
    authorize(undefined)
    await Promise.resolve()
    expect(getMobileAccessPolicy().mode).toBe('disabled')
    expect(revoke).not.toHaveBeenCalled()
    const personal = createLocalOrcaProfile({}, root)
    setActiveOrcaProfile(personal.profile.id, root)
    await Promise.resolve()
    expect(revoke).toHaveBeenCalledOnce()
    expect(getMobileAccessPolicy().mode).toBe('disabled')
    const { profile, index } = ensureActiveOrcaProfile(root)
    initializeActiveTeamProfile(root, profile, index.profiles)
    expect(getMobileAccessPolicy().mode).toBe('disabled')
  } finally {
    stop()
  }
})
