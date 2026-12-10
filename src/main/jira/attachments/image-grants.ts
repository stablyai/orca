import { randomUUID } from 'node:crypto'
import { JIRA_IMAGE_SCHEME } from '../../../shared/jira/jira-attachment-image'
import { attachmentImagesEpoch } from './image-cache'
import type { JiraSite } from '../../../shared/jira/jira-types'
import type { AttachmentMeta } from './meta'
import type { JiraAvatarImageSource } from './avatar-image-source'

const GRANT_TTL_MS = 30 * 60_000
const MAX_GRANTS = 2048
export type JiraImageSource = (AttachmentMeta & { kind?: undefined }) | JiraAvatarImageSource
type ImageGrant = { siteId: string; meta: JiraImageSource; epoch: number; expiresAt: number }
// Insertion order is expiry order: a refreshed grant is re-inserted, and every grant shares one TTL.
const grants = new Map<string, ImageGrant>()
const references = new Map<string, string>()

function isGrantLive(grant: ImageGrant): boolean {
  return grant.expiresAt > Date.now() && grant.epoch === attachmentImagesEpoch(grant.siteId)
}

function revokeGrant(reference: string, grant: ImageGrant): void {
  grants.delete(reference)
  const identity = `${grant.siteId}::${grant.meta.id}`
  if (references.get(identity) === reference) {
    references.delete(identity)
  }
}

// Stops at the first unexpired grant; stale-epoch grants are revoked when looked up or evicted.
function revokeExpired(): void {
  for (const [reference, grant] of grants) {
    if (grant.expiresAt > Date.now()) {
      return
    }
    revokeGrant(reference, grant)
  }
}

export function registerAttachmentImageGrant(site: JiraSite, meta: JiraImageSource): string {
  revokeExpired()
  const identity = `${site.id}::${meta.id}`
  const existing = references.get(identity)
  const existingGrant = existing ? grants.get(existing) : undefined
  if (existing && existingGrant) {
    grants.delete(existing)
    if (isGrantLive(existingGrant)) {
      existingGrant.meta = meta
      existingGrant.expiresAt = Date.now() + GRANT_TTL_MS
      grants.set(existing, existingGrant)
      return `${JIRA_IMAGE_SCHEME}://attachment/${existing}`
    }
    references.delete(identity)
  }
  while (grants.size >= MAX_GRANTS) {
    const oldest = grants.entries().next().value
    if (!oldest) {
      break
    }
    revokeGrant(oldest[0], oldest[1])
  }
  const reference = randomUUID()
  grants.set(reference, {
    siteId: site.id,
    meta,
    epoch: attachmentImagesEpoch(site.id),
    expiresAt: Date.now() + GRANT_TTL_MS
  })
  references.set(identity, reference)
  return `${JIRA_IMAGE_SCHEME}://attachment/${reference}`
}

export function attachmentImageGrant(reference: string): ImageGrant | null {
  revokeExpired()
  const grant = grants.get(reference)
  if (!grant) {
    return null
  }
  if (!isGrantLive(grant)) {
    revokeGrant(reference, grant)
    return null
  }
  return grant
}

export function isAttachmentImageGrantCurrent(reference: string, grant: ImageGrant): boolean {
  return attachmentImageGrant(reference) === grant
}
