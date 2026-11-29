import { afterEach, describe, expect, it, vi } from 'vitest'
import { artifactRequest } from '../../artifacts/artifact-cloud-request'
import { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import { skillCloudRequest } from './skill-cloud-request'
import { uploadSkillPackageToSignedPolicy } from './skill-cloud-direct-upload'
import { runSkillCloudOperation } from './skill-cloud-auth'
import { ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE } from '../../../shared/orca-cloud-policy'

afterEach(() => vi.unstubAllGlobals())

describe('Orca-hosted sharing', () => {
  it('refuses artifacts, skill requests, and uploads without calling fetch', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(artifactRequest('https://share.onorca.dev', 'token', '/slug')).rejects.toThrow(
      ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    )
    await expect(
      skillCloudRequest({
        apiUrl: 'https://share.onorca.dev',
        authToken: 'token',
        path: '/v1/skill-shares'
      })
    ).rejects.toThrow(ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE)
    await expect(
      uploadSkillPackageToSignedPolicy({
        policy: { url: 'https://bucket.example.test/upload', fields: {} },
        archivePath: '/nonexistent',
        expectedBytes: 0
      })
    ).rejects.toThrow(ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores a development auth token override', async () => {
    const operation = vi.fn(async () => 'sent')
    const result = await runSkillCloudOperation({
      userDataPath: '/tmp/kairo-cloud-boundary',
      options: {
        authToken: 'legacy-token',
        apiUrl: 'https://share.onorca.dev'
      },
      operation
    })

    expect(result).toEqual({
      status: 'unconfigured',
      message: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
    expect(operation).not.toHaveBeenCalled()
  })

  it('ignores a legacy artifact-sharing preference', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const service = new ArtifactCloudService('/tmp/kairo-cloud-boundary', () => true)

    await expect(service.list({})).resolves.toEqual({
      status: 'unconfigured',
      message: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})
