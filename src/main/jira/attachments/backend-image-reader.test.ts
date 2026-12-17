import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendRuntimeJiraImageParamsSchema } from '../../../shared/backend/backend-runtime-contract'
import { jiraImageReference } from '../../../shared/jira/jira-attachment-image'
import type { JiraClientForSite } from '../authenticated-request'
import { createBackendJiraImageReader } from './backend-image-reader'
import type * as ImageCache from './image-cache'
import type * as ImageGrants from './image-grants'

type GrantsModule = typeof ImageGrants
type CacheModule = typeof ImageCache

const client: JiraClientForSite = {
  site: {
    id: 'site-1',
    siteUrl: 'https://example.atlassian.net',
    email: 'qa@example.test',
    displayName: 'QA',
    accountId: 'qa',
    authType: 'cloud'
  },
  authorization: 'Bearer x'
}
const meta = { id: '10001', filename: 'shot.png', mimeType: 'image/png', size: 4 }

// One backend incarnation: its own grant table, as after a backend process restart.
async function startBackend(): Promise<{ grants: GrantsModule; cache: CacheModule }> {
  vi.resetModules()
  return { grants: await import('./image-grants'), cache: await import('./image-cache') }
}

describe('backend Jira image reader', () => {
  let backend: { grants: GrantsModule; cache: CacheModule }
  let incarnation: string | null

  beforeEach(async () => {
    backend = await startBackend()
    incarnation = 'incarnation-a'
  })

  function createReader(): ReturnType<typeof createBackendJiraImageReader> {
    const reader = createBackendJiraImageReader({
      getIncarnation: () => incarnation,
      callRuntimeControl: async (_method, params) => {
        const { reference, fallback } = BackendRuntimeJiraImageParamsSchema.parse(params)
        if (fallback) {
          backend.grants.restoreAttachmentImageGrant(fallback)
        }
        return backend.grants.attachmentImageGrant(reference)
          ? { mimeType: 'image/png', dataBase64: 'AAECAw==' }
          : null
      }
    })
    backend.grants.setAttachmentImageGrantListener((grant) => reader.recordGrants([grant]))
    return reader
  }

  it('keeps attachment capacity through avatar churn and restores both kinds after restart', async () => {
    const reader = createReader()
    const attachment = jiraImageReference(
      backend.grants.registerAttachmentImageGrant(client.site, meta)
    )!
    let avatar = ''
    for (let i = 0; i < 2049; i++) {
      const url = `https://example.atlassian.net/secure/useravatar?avatarId=${i}`
      avatar = jiraImageReference(
        backend.grants.registerAttachmentImageGrant(client.site, {
          kind: 'avatar',
          id: `avatar:${url}`,
          url
        })
      )!
    }
    expect(backend.grants.attachmentImageGrant(attachment)).not.toBeNull()
    backend = await startBackend()
    incarnation = 'incarnation-b'
    expect(await reader.read(attachment)).not.toBeNull()
    expect(await reader.read(avatar)).not.toBeNull()
  })

  it('keeps a grant revoked inside the same backend incarnation revoked', async () => {
    const reader = createReader()
    const reference = jiraImageReference(
      backend.grants.registerAttachmentImageGrant(client.site, meta)
    )!
    expect(await reader.read(reference)).not.toBeNull()

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })

  it('restores a mirrored grant only into a later incarnation, once', async () => {
    const reader = createReader()
    const reference = jiraImageReference(
      backend.grants.registerAttachmentImageGrant(client.site, meta)
    )!

    backend = await startBackend()
    incarnation = 'incarnation-b'
    const image = await reader.read(reference)
    expect(image && [...image.data]).toEqual([0, 1, 2, 3])

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })

  it('records the backend that answered when a read raced its startup', async () => {
    const reader = createReader()
    const reference = jiraImageReference(
      backend.grants.registerAttachmentImageGrant(client.site, meta)
    )!
    backend = await startBackend()
    incarnation = null
    const call = reader.read(reference)
    incarnation = 'incarnation-b'
    expect(await call).not.toBeNull()

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })

  it('does not restore a grant into a backend that already cleared its site', async () => {
    const reader = createReader()
    const reference = jiraImageReference(
      backend.grants.registerAttachmentImageGrant(client.site, meta)
    )!
    backend = await startBackend()
    incarnation = 'incarnation-b'
    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })
})
