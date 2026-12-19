import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactListItem } from '../../../shared/artifacts/artifacts'
import { SharingUnavailableOnHostError } from '../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import { ARTIFACT_INDEX_URL_ENV } from '../../artifacts/artifact-index-source'
import { RuntimeArtifactController } from './runtime-artifact-controller'

const INDEX_URL = 'http://127.0.0.1:9/index.json'
const EXTERNAL_URL = 'http://127.0.0.1:9/page.html'

const externalItem: ArtifactListItem = {
  artifact: {
    version: 1,
    slug: 'external-abc',
    title: 'From the bucket',
    originalFileName: 'page.html',
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt: '',
    updatedAt: '2026-12-07T00:00:00.000Z',
    expiresAt: '',
    byteSize: 0,
    deletedAt: null,
    source: 'external'
  },
  shareUrl: EXTERNAL_URL
}
const cloudItem: ArtifactListItem = {
  artifact: { ...externalItem.artifact, slug: 'cloud-1', title: 'Cloud', source: undefined },
  shareUrl: 'https://share.onorca.dev/a/cloud-1'
}

function stubIndex(): void {
  vi.stubGlobal('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    expect([INDEX_URL, EXTERNAL_URL]).toContain(url)
    return new Response(
      init?.method === 'HEAD'
        ? null
        : JSON.stringify({ artifacts: [{ url: EXTERNAL_URL, title: 'From the bucket' }] }),
      { status: 200 }
    )
  }) as typeof fetch)
}

function service(list: ArtifactCloudService['list']): ArtifactCloudService {
  return { list } as unknown as ArtifactCloudService
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env[ARTIFACT_INDEX_URL_ENV]
})

describe('RuntimeArtifactController.list', () => {
  it('serves the external index on a host with no cloud service', async () => {
    stubIndex()
    process.env[ARTIFACT_INDEX_URL_ENV] = INDEX_URL
    const result = await new RuntimeArtifactController().list({})
    expect(result.status).toBe('ok')
    expect(result.status === 'ok' && result.value.artifacts.map((item) => item.shareUrl)).toEqual([
      EXTERNAL_URL
    ])
  })

  it('still refuses when there is neither a service nor an index', async () => {
    const controller = new RuntimeArtifactController()
    await expect(controller.list({})).rejects.toBeInstanceOf(SharingUnavailableOnHostError)
  })

  it('merges external items ahead of the cloud page, first page only', async () => {
    stubIndex()
    process.env[ARTIFACT_INDEX_URL_ENV] = INDEX_URL
    const list = vi.fn(async () => ({
      status: 'ok' as const,
      value: { artifacts: [cloudItem], nextCursor: 'page-2' }
    }))
    const controller = new RuntimeArtifactController()
    controller.setService(service(list))
    const first = await controller.list({})
    expect(first).toMatchObject({
      status: 'ok',
      value: {
        nextCursor: 'page-2',
        artifacts: [{ shareUrl: EXTERNAL_URL }, { shareUrl: cloudItem.shareUrl }]
      }
    })
    const next = await controller.list({ cursor: 'page-2' })
    expect(next).toMatchObject({
      status: 'ok',
      value: { artifacts: [{ shareUrl: cloudItem.shareUrl }] }
    })
  })

  it('falls back to the external index when the cloud service refuses', async () => {
    stubIndex()
    process.env[ARTIFACT_INDEX_URL_ENV] = INDEX_URL
    const controller = new RuntimeArtifactController()
    controller.setService(
      service(async () => {
        throw new SharingUnavailableOnHostError()
      })
    )
    const result = await controller.list({})
    expect(result).toMatchObject({
      status: 'ok',
      value: { artifacts: [{ shareUrl: EXTERNAL_URL }] }
    })
  })
})
