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
  JIRA_IMAGE_BUDGETS,
  JIRA_IMAGE_MAX_BYTES,
  createJiraImageReadSlots,
  isJiraImageMimeType,
  takeFreeJiraImageReadSlot,
  type JiraImageKind
} from '../../../shared/jira/jira-attachment-image'
import { withJiraDeadline } from '../jira-read-failure'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

type ReadInterest = { controller: AbortController; readers: number; releaseSlot: () => void }
const downloads = new PrioritySemaphore(3)
const interests = {
  attachment: new Map<string, ReadInterest>(),
  avatar: new Map<string, ReadInterest>()
}
const readSlots = createJiraImageReadSlots()

async function joinRead(
  kind: JiraImageKind,
  key: string,
  signal?: AbortSignal
): Promise<ReadInterest> {
  const pending = interests[kind]
  let interest = pending.get(key)
  if (!interest || interest.controller.signal.aborted) {
    const releaseSlot =
      takeFreeJiraImageReadSlot(readSlots, kind) ??
      (await readSlots[kind].acquire(JIRA_IMAGE_BUDGETS[kind].priority, signal))
    // Another reader of the same image may have started it while this one waited.
    interest = pending.get(key)
    if (interest && !interest.controller.signal.aborted) {
      releaseSlot()
    } else {
      interest = { controller: new AbortController(), readers: 0, releaseSlot }
      pending.set(key, interest)
    }
  }
  interest.readers += 1
  return interest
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
  const budget = JIRA_IMAGE_BUDGETS[kind]
  const pending = interests[kind]
  const key = `${client.site.id}::${attachmentImagesEpoch(client.site.id)}::${meta.id}`
  const owned = await joinRead(kind, key, signal)
  try {
    return await waitForPromiseWithSignal(
      loadAttachmentBytesWithCache({
        siteId: client.site.id,
        imageId: meta.id,
        kind,
        signal: owned.controller.signal,
        load: async () => {
          const release = await downloads.acquire(budget.priority, owned.controller.signal)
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
      if (pending.get(key) === owned) {
        pending.delete(key)
      }
      owned.releaseSlot()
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
