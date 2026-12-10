import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JiraSite } from '../../../shared/jira/jira-types'
import { JIRA_IMAGE_BUDGETS } from '../../../shared/jira/jira-attachment-image'
import type { JiraClientForSite } from '../authenticated-request'
import type { JiraImageSource } from './image-grants'

const { requests } = vi.hoisted(() => {
  const requests: { url: string; resolve: () => void }[] = []
  return { requests }
})

vi.mock('../authenticated-request', () => ({
  apiBasePath: () => '/rest/api/2',
  jiraRequestBinary: (_client: unknown, url: string) =>
    new Promise((resolve) =>
      requests.push({
        url,
        resolve: () => resolve({ data: new Uint8Array([1]).buffer, contentType: 'image/png' })
      })
    )
}))

const { readAttachmentImageBytes } = await import('./image-bytes')
const { _resetAttachmentImageCache } = await import('./image-cache')

const site: JiraSite = {
  id: 'bytes-site',
  siteUrl: 'https://jira.example.test',
  displayName: 'Jira',
  accountId: 'viewer',
  email: '',
  authType: 'server'
}
const client: JiraClientForSite = { site, authorization: 'Bearer token' }
const avatar = (id: string): JiraImageSource => ({
  kind: 'avatar',
  id,
  url: `https://jira.example.test/secure/useravatar?avatarId=${id}`
})
const attachment: JiraImageSource = {
  id: 'attachment',
  filename: 'a.png',
  mimeType: 'image/png',
  size: 1,
  contentUrl: 'https://jira.example.test/secure/attachment/1/a.png'
}

async function flush(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve()
  }
}

afterEach(async () => {
  for (const request of requests) {
    request.resolve()
  }
  await flush()
  requests.length = 0
  _resetAttachmentImageCache()
})

describe('readAttachmentImageBytes budgets', () => {
  it('downloads queued attachments before queued avatars', async () => {
    const reads = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      readAttachmentImageBytes(client, avatar(id))
    )
    reads.push(readAttachmentImageBytes(client, attachment))
    await flush()
    expect(requests).toHaveLength(3)
    requests[0].resolve()
    await flush()
    expect(requests.at(-1)?.url).toBe(attachment.contentUrl)
    for (let round = 0; round < 3; round += 1) {
      requests.forEach((request) => request.resolve())
      await flush()
    }
    await Promise.allSettled(reads)
  })

  it('queues a full page of avatars past their read budget while attachments still load first', async () => {
    const reads = Array.from({ length: 50 }, (_, index) =>
      readAttachmentImageBytes(client, avatar(`page-${index}`))
    )
    await flush()
    expect(requests).toHaveLength(3)
    reads.push(readAttachmentImageBytes(client, attachment))
    await flush()
    requests[0].resolve()
    await flush()
    expect(requests.at(-1)?.url).toBe(attachment.contentUrl)
    for (let round = 0; round < 50 && requests.length < 51; round += 1) {
      requests.forEach((request) => request.resolve())
      await flush()
    }
    requests.forEach((request) => request.resolve())
    const images = await Promise.all(reads)
    expect(new Set(requests.map((request) => request.url)).size).toBe(51)
    expect(images.every((image) => image !== null)).toBe(true)
  })

  it('still rejects attachments past their read budget', async () => {
    const { maxPendingReads } = JIRA_IMAGE_BUDGETS.attachment
    const reads = Array.from({ length: maxPendingReads }, (_, index) =>
      readAttachmentImageBytes(client, { ...attachment, id: `attachment-${index}` })
    )
    await expect(
      readAttachmentImageBytes(client, { ...attachment, id: 'overflow' })
    ).rejects.toThrow('Jira image queue is full.')
    for (let round = 0; round < maxPendingReads; round += 1) {
      requests.forEach((request) => request.resolve())
      await flush()
    }
    await expect(Promise.all(reads)).resolves.toHaveLength(maxPendingReads)
  })
})
