import { beforeEach, describe, expect, it, vi } from 'vitest'
import { jiraImageReference } from '../../../shared/jira/jira-attachment-image'
import type { JiraClientForSite } from '../authenticated-request'
import { createBackendJiraImageReader } from './backend-image-reader'
import type * as ImageCache from './image-cache'
import type * as ImageGrants from './image-grants'

type GrantsModule = typeof ImageGrants
type CacheModule = typeof ImageCache

const client = {
  site: { id: 'site-1', siteUrl: 'https://example.atlassian.net', authType: 'cloud' },
  authorization: 'Bearer x'
} as unknown as JiraClientForSite
const meta = { id: '10001', filename: 'shot.png', mimeType: 'image/png', size: 4 }

// One backend incarnation: its own grant table, as after a backend process restart.
async function startBackend(): Promise<{ grants: GrantsModule; cache: CacheModule }> {
  vi.resetModules()
  return { grants: await import('./image-grants'), cache: await import('./image-cache') }
}

describe('backend Jira image reader', () => {
  let backend: { grants: GrantsModule; cache: CacheModule }
  let incarnation: string

  beforeEach(async () => {
    backend = await startBackend()
    incarnation = 'incarnation-a'
  })

  function createReader(): ReturnType<typeof createBackendJiraImageReader> {
    const reader = createBackendJiraImageReader({
      getIncarnation: () => incarnation,
      fetch: async () =>
        new Response(new Uint8Array([0, 1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
      callRuntimeControl: async (_method, params) => {
        const { reference, fallback } = params as {
          reference: string
          fallback?: Parameters<GrantsModule['restoreAttachmentImageGrant']>[0]
        }
        if (fallback) {
          backend.grants.restoreAttachmentImageGrant(fallback)
        }
        return backend.grants.attachmentImageGrant(reference)
          ? {
              url: 'https://example.atlassian.net/a',
              headers: [],
              redirect: 'follow',
              mimeType: 'image/png'
            }
          : null
      }
    })
    backend.grants.setAttachmentImageGrantListener((grant) => reader.recordGrants([grant]))
    return reader
  }

  it('keeps a grant revoked inside the same backend incarnation revoked', async () => {
    const reader = createReader()
    const reference = jiraImageReference(backend.grants.registerAttachmentImageGrant(client, meta))!
    expect(await reader.read(reference)).not.toBeNull()

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })

  it('restores a mirrored grant only into a later incarnation, once', async () => {
    const reader = createReader()
    const reference = jiraImageReference(backend.grants.registerAttachmentImageGrant(client, meta))!

    backend = await startBackend()
    incarnation = 'incarnation-b'
    const image = await reader.read(reference)
    expect(image && [...new Uint8Array(await image.arrayBuffer())]).toEqual([0, 1, 2, 3])

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })
})
