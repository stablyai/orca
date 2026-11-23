import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { SkillCloudService } from './skill-cloud-package-service'

const sharing = { enabled: true }
const team = vi.hoisted(() => ({ blocked: false }))

vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  isTeamFeatureBlocked: () => team.blocked
}))

vi.mock('../../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'p', cloud: { userId: 'u' } } })
}))
vi.mock('../../orca-profiles/cloud-auth/profile-cloud-auth-config', () => ({
  getOrcaCloudAuthConfig: () => ({ configured: true, config: {} })
}))
vi.mock('../../orca-profiles/cloud-auth/profile-cloud-server-preferences', () => ({
  requiresExplicitCloudServiceUrl: () => false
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
    return { status: 'ok', value: await operation({ accessToken: 'token' }) }
  }
}))

describe('SkillCloudService public writes', () => {
  afterEach(() => {
    setMainHttpClient(null)
    sharing.enabled = true
    team.blocked = false
  })

  it('stops a write a team blocks while the network is still getting ready', async () => {
    const sent = vi.fn()
    setMainHttpClient({
      fetch: async (_url, init) => {
        team.blocked = true
        init?.beforeSend?.()
        sent()
        return Response.json({ share: {} })
      },
      proxySession: () => null
    })
    await expect(new SkillCloudService('/unused').createShare('pkg', {})).rejects.toThrow(
      'Skill sharing is turned off by your team.'
    )
    expect(sent).not.toHaveBeenCalled()
  })

  it('reports the refusal rather than a version that is already published', async () => {
    setMainHttpClient({
      fetch: async () => {
        team.blocked = true
        return Response.json(
          { package: { versions: [{ archiveSha256: 'a', compressedBytes: 1 }] } },
          { status: 500 }
        )
      },
      proxySession: () => null
    })
    await expect(
      new SkillCloudService('/unused').publishVersion({
        archivePath: '/unused.zip',
        archiveSha256: 'a',
        compressedBytes: 1,
        packageId: 'pkg',
        releaseNotes: ''
      })
    ).rejects.toThrow('Skill sharing is turned off by your team.')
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
