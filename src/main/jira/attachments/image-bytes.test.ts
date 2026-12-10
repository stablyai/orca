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

const { readJiraImageBytes } = await import('./image-bytes')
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

describe('readJiraImageBytes budgets', () => {
  it('downloads queued attachments before queued avatars', async () => {
    const reads = ['a', 'b', 'c', 'd', 'e'].map((id) => readJiraImageBytes(client, avatar(id)))
    reads.push(readJiraImageBytes(client, attachment))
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

  it('rejects avatars past their own read budget without blocking attachments', async () => {
    const { maxPendingReads } = JIRA_IMAGE_BUDGETS.avatar
    const reads = Array.from({ length: maxPendingReads }, (_, index) =>
      readJiraImageBytes(client, avatar(`queued-${index}`))
    )
    await expect(readJiraImageBytes(client, avatar('overflow'))).rejects.toThrow(
      'Jira image queue is full.'
    )
    reads.push(readJiraImageBytes(client, attachment))
    await flush()
    for (let round = 0; round < maxPendingReads; round += 1) {
      requests.forEach((request) => request.resolve())
      await flush()
    }
    await expect(Promise.all(reads)).resolves.toHaveLength(maxPendingReads + 1)
  })
})
