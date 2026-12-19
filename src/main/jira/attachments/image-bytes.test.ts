import { afterEach, expect, it, vi } from 'vitest'
import type { JiraSite } from '../../../shared/jira/jira-types'
import type { JiraClientForSite } from '../authenticated-request'
import type { JiraAvatarImageSource } from './avatar-image-source'
import type { AttachmentMeta } from './meta'

const network = vi.hoisted(() => {
  const responders = new Map<string, () => void>()
  const arrivals = new Map<string, PromiseWithResolvers<void>>()
  const arrival = (url: string): PromiseWithResolvers<void> => {
    let waiter = arrivals.get(url)
    if (!waiter) {
      waiter = Promise.withResolvers<void>()
      arrivals.set(url, waiter)
    }
    return waiter
  }
  return {
    request: (url: string) =>
      new Promise((resolve) => {
        responders.set(url, () =>
          resolve({ data: new Uint8Array([1]).buffer, contentType: 'image/png' })
        )
        arrival(url).resolve()
      }),
    requested: (url: string): Promise<void> => arrival(url).promise,
    respond: (url: string): void => responders.get(url)?.(),
    respondAll: (): void => responders.forEach((respond) => respond()),
    reset: (): void => {
      responders.clear()
      arrivals.clear()
    }
  }
})

vi.mock('../authenticated-request', () => ({
  apiBasePath: () => '/rest/api/2',
  jiraRequestBinary: (_client: unknown, url: string) => network.request(url)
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
const ATTACHMENT_URL = 'https://jira.example.test/secure/attachment/1/a.png'
const attachment: AttachmentMeta = {
  id: 'attachment',
  filename: 'a.png',
  mimeType: 'image/png',
  size: 1,
  contentUrl: ATTACHMENT_URL
}

afterEach(() => {
  network.reset()
  _resetAttachmentImageCache()
})

it('downloads an attachment while avatar downloads are in flight', async () => {
  const avatars = ['a', 'b', 'c'].map((id): JiraAvatarImageSource => ({
    kind: 'avatar',
    id,
    url: `https://jira.example.test/secure/useravatar?avatarId=${id}`
  }))
  const avatarReads = avatars.map((image) => readAttachmentImageBytes(client, image))
  await Promise.all(avatars.map((image) => network.requested(image.url)))

  const attachmentRead = readAttachmentImageBytes(client, attachment)
  await network.requested(ATTACHMENT_URL)
  network.respond(ATTACHMENT_URL)
  await expect(attachmentRead).resolves.toMatchObject({ mimeType: 'image/png' })

  network.respondAll()
  await expect(Promise.all(avatarReads)).resolves.toHaveLength(3)
})
