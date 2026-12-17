import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiraClientForSite } from '../authenticated-request'

const { loadAttachmentDataUrlWithCache } = vi.hoisted(() => ({
  loadAttachmentDataUrlWithCache: vi.fn()
}))
vi.mock('./image-cache', () => ({ loadAttachmentDataUrlWithCache }))

import { loadIssueImageAttachments } from './images'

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

// Attachments at the exact byte limit decode to a base64 payload whose naive
// length estimate overshoots the cap by its padding bytes.
function dataUrlFor(byteLength: number): string {
  return `data:image/png;base64,${Buffer.alloc(byteLength, 7).toString('base64')}`
}

describe('loadIssueImageAttachments byte accounting', () => {
  beforeEach(() => {
    loadAttachmentDataUrlWithCache.mockReset()
  })

  it('keeps an attachment at the exact size cap whose base64 padding inflates the estimate', async () => {
    const id = '10001'
    loadAttachmentDataUrlWithCache.mockImplementation(
      async ({ attachmentId }: { attachmentId: string }) =>
        attachmentId === id ? dataUrlFor(2 * 1024 * 1024) : null
    )
    const images = await loadIssueImageAttachments(
      client,
      [{ id, filename: 'shot.png', mimeType: 'image/png', size: 2 * 1024 * 1024 }],
      [id]
    )
    expect(images).toHaveLength(1)
    expect(images[0]?.byteSize).toBe(2 * 1024 * 1024)
  })

  it('keeps an attachment one byte under the cap whose padding pushes the estimate past it', async () => {
    const id = '10002'
    loadAttachmentDataUrlWithCache.mockImplementation(
      async ({ attachmentId }: { attachmentId: string }) =>
        attachmentId === id ? dataUrlFor(2 * 1024 * 1024 - 1) : null
    )
    const images = await loadIssueImageAttachments(
      client,
      [{ id, filename: 'shot.png', mimeType: 'image/png', size: 2 * 1024 * 1024 - 1 }],
      [id]
    )
    expect(images).toHaveLength(1)
    expect(images[0]?.byteSize).toBe(2 * 1024 * 1024 - 1)
  })

  it('still drops attachments past the cap and counts the exact size against the total budget', async () => {
    const over = '20001'
    const fits = '20002'
    loadAttachmentDataUrlWithCache.mockImplementation(
      async ({ attachmentId }: { attachmentId: string }) =>
        attachmentId === over
          ? dataUrlFor(2 * 1024 * 1024 + 1)
          : attachmentId === fits
            ? dataUrlFor(1024)
            : null
    )
    const images = await loadIssueImageAttachments(
      client,
      [
        { id: over, filename: 'big.png', mimeType: 'image/png', size: 0 },
        { id: fits, filename: 'small.png', mimeType: 'image/png', size: 1024 }
      ],
      [over, fits]
    )
    expect(images.map((image) => image.id)).toEqual([fits])
    expect(images[0]?.byteSize).toBe(1024)
  })
})
