import { jiraRequestBinary, type JiraClientForSite } from '../authenticated-request'
import type { JiraImageSource } from './image-grants'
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
  isJiraImageMimeType,
  type JiraImageKind
} from '../../../shared/jira/jira-attachment-image'
import { withJiraDeadline } from '../jira-read-failure'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

type ReadInterest = { controller: AbortController; readers: number }
// Avatars download on their own permits so a page of them never holds attachment downloads.
const downloads: Record<JiraImageKind, PrioritySemaphore> = {
  attachment: new PrioritySemaphore(3),
  avatar: new PrioritySemaphore(3)
}
const interests: Record<JiraImageKind, Map<string, ReadInterest>> = {
  attachment: new Map(),
  avatar: new Map()
}

export async function readAttachmentImageBytes(
  client: JiraClientForSite,
  meta: JiraImageSource,
  signal?: AbortSignal
): Promise<AttachmentImageBytes | null> {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Jira image request cancelled')
  }
  const cached = getCachedAttachmentBytes(client.site.id, meta.id)
  if (cached) {
    return cached
  }
  const kind = meta.kind ?? 'attachment'
  const pending = interests[kind]
  const epoch = attachmentImagesEpoch(client.site.id)
  const key = `${client.site.id}::${epoch}::${meta.id}`
  let interest = pending.get(key)
  if (!interest || interest.controller.signal.aborted) {
    if (kind === 'attachment' && pending.size >= JIRA_IMAGE_MAX_PENDING_READS) {
      throw new Error('Jira image queue is full.')
    }
    interest = { controller: new AbortController(), readers: 0 }
    pending.set(key, interest)
  }
  const owned = interest
  owned.readers += 1
  try {
    return await waitForPromiseWithSignal(
      loadAttachmentBytesWithCache({
        siteId: client.site.id,
        imageId: meta.id,
        kind,
        signal: owned.controller.signal,
        load: async () => {
          const release = await downloads[kind].acquire(0, owned.controller.signal)
          try {
            if (epoch !== attachmentImagesEpoch(client.site.id)) {
              return null
            }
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
      if (pending.get(key) === owned) {
        pending.delete(key)
      }
    }
  }
}

async function downloadJiraImage(
  client: JiraClientForSite,
  meta: JiraImageSource,
  signal: AbortSignal
): Promise<AttachmentImageBytes | null> {
  const avatar = meta.kind === 'avatar'
  const url = avatar ? meta.url : attachmentContentUrl(client.site, meta)?.href
  if (!url) {
    return null
  }
  const binary = await withJiraDeadline(signal, 30_000, (deadline) =>
    waitForPromiseWithSignal(
      jiraRequestBinary(client, url, {
        maxBytes: JIRA_IMAGE_MAX_BYTES,
        signal: deadline
      }),
      deadline
    )
  )
  const reported = binary.contentType.split(';')[0]?.trim().toLowerCase()
  const mimeType =
    !avatar && (!reported || reported === 'application/octet-stream')
      ? meta.mimeType.toLowerCase()
      : reported
  if (!mimeType || !isJiraImageMimeType(mimeType) || binary.data.byteLength === 0) {
    return null
  }
  return { data: new Uint8Array(binary.data), mimeType }
}
