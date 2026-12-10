import { jiraRequestBinary, type JiraClientForSite } from '../authenticated-request'
import type { AttachmentMeta } from './meta'
import type { JiraAvatarImageSource } from './avatar-image-source'
import { attachmentContentUrl } from './content-url'
import {
  loadAttachmentBytesWithCache,
  type AttachmentImageBytes,
  attachmentImagesEpoch,
  getCachedAttachmentBytes
} from './image-cache'
import {
  JIRA_IMAGE_MAX_BYTES,
  JIRA_IMAGE_MAX_PENDING_READS,
  isJiraImageMimeType
} from '../../../shared/jira/jira-attachment-image'
import { withJiraDeadline } from '../jira-read-failure'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

const downloads = new PrioritySemaphore(3)
const interests = new Map<string, { controller: AbortController; readers: number }>()

export async function readJiraImageBytes(
  client: JiraClientForSite,
  meta: AttachmentMeta | JiraAvatarImageSource,
  signal?: AbortSignal
): Promise<AttachmentImageBytes | null> {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Jira image request cancelled')
  }
  const cached = getCachedAttachmentBytes(client.site.id, meta.id)
  if (cached) {
    return cached
  }
  const key = `${client.site.id}::${attachmentImagesEpoch(client.site.id)}::${meta.id}`
  let interest = interests.get(key)
  if (!interest || interest.controller.signal.aborted) {
    if (interests.size >= JIRA_IMAGE_MAX_PENDING_READS) {
      throw new Error('Jira image queue is full.')
    }
    interest = { controller: new AbortController(), readers: 0 }
    interests.set(key, interest)
  }
  const owned = interest
  owned.readers += 1
  try {
    return await waitForPromiseWithSignal(
      loadAttachmentBytesWithCache({
        siteId: client.site.id,
        attachmentId: meta.id,
        signal: owned.controller.signal,
        load: async () => {
          const release = await downloads.acquire(0, owned.controller.signal)
          try {
            return await downloadJiraImage(client, meta, owned.controller.signal)
          } finally {
            release()
          }
        }
      }),
      signal
    )
  } finally {
    owned.readers -= 1
    if (owned.readers === 0) {
      owned.controller.abort()
      if (interests.get(key) === owned) {
        interests.delete(key)
      }
    }
  }
}

async function downloadJiraImage(
  client: JiraClientForSite,
  meta: AttachmentMeta | JiraAvatarImageSource,
  signal: AbortSignal
): Promise<AttachmentImageBytes | null> {
  const avatar = 'urls' in meta
  const attachmentUrl = avatar ? null : attachmentContentUrl(client.site, meta)
  const urls = avatar ? meta.urls : attachmentUrl ? [attachmentUrl.href] : []
  return withJiraDeadline(signal, 30_000, async (deadline) => {
    for (const url of urls) {
      try {
        const binary = await waitForPromiseWithSignal(
          jiraRequestBinary(client, url, {
            maxBytes: avatar ? 512 * 1024 : JIRA_IMAGE_MAX_BYTES,
            signal: deadline,
            rejectRedirects: avatar
          }),
          deadline
        )
        const reported = binary.contentType.split(';')[0]?.trim().toLowerCase()
        const mimeType =
          !avatar && (!reported || reported === 'application/octet-stream')
            ? meta.mimeType.toLowerCase()
            : reported
        if (mimeType && isJiraImageMimeType(mimeType) && binary.data.byteLength > 0) {
          return { data: new Uint8Array(binary.data), mimeType }
        }
      } catch (error) {
        if (!avatar || deadline.aborted) {
          throw error
        }
      }
    }
    return null
  })
}
