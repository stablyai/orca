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

  it('keeps a grant revoked inside the same backend incarnation revoked', async () => {
    const reader = createReader()
    const reference = jiraImageReference(backend.grants.registerAttachmentImageGrant(client, meta))!
    expect(await reader.read(reference)).not.toBeNull()

    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })

  it('does not restore a grant into a backend that already cleared its site', async () => {
    const reader = createReader()
    const reference = jiraImageReference(backend.grants.registerAttachmentImageGrant(client, meta))!
    backend = await startBackend()
    incarnation = 'incarnation-b'
    backend.cache.clearAttachmentImagesForSite('site-1')

    expect(await reader.read(reference)).toBeNull()
  })
})
