import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { SkillCloudService } from './skill-cloud-package-service'

const sharing = { enabled: true }

vi.mock('../../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'p', cloud: { userId: 'u' } } })
}))
vi.mock('../../orca-profiles/cloud-auth/profile-cloud-auth-config', () => ({
  getOrcaCloudAuthConfig: () => ({ configured: true, config: {} })
}))
// The refresh is where a slow token exchange lets the switch change before the write.
vi.mock('../../orca-profiles/cloud-session/profile-cloud-session-refresh', () => ({
  runWithFreshOrcaCloudSession: async (
    _config: unknown,
    _active: unknown,
    _userDataPath: string,
    operation: (session: { accessToken: string }) => Promise<unknown>
  ) => {
    sharing.enabled = false
    return {
      status: 'ok',
      value: await operation({ accessToken: 'token' }),
      persistence: 'encrypted' as const
    }
  }
}))

describe('SkillCloudService public writes', () => {
  afterEach(() => {
    setMainHttpClient(null)
    sharing.enabled = true
  })

  it('rechecks sharing after the sign-in refresh, before any request', async () => {
    const fetch = vi.fn(async () => Response.json({}))
    setMainHttpClient({ fetch, proxySession: () => null })
    const service = new SkillCloudService('/unused')
    const beforeWrite = async (): Promise<void> => {
      if (!sharing.enabled) {
        throw new Error('sharing off')
      }
    }

    await expect(service.createShare('pkg', {}, beforeWrite)).rejects.toThrow('sharing off')
    sharing.enabled = true
    await expect(
      service.publishVersion(
        {
          archivePath: '/unused.zip',
          archiveSha256: 'a',
          compressedBytes: 1,
          packageId: 'pkg',
          releaseNotes: ''
        },
        beforeWrite
      )
    ).rejects.toThrow('sharing off')
    expect(fetch).not.toHaveBeenCalled()
  })
})
