import { randomUUID } from 'node:crypto'
import { JIRA_IMAGE_SCHEME } from '../../../shared/jira/jira-attachment-image'
import { attachmentImagesEpoch } from './image-cache'
import type { JiraClientForSite } from '../authenticated-request'
import type { AttachmentMeta } from './meta'

const GRANT_TTL_MS = 30 * 60_000
const MAX_GRANTS = 2048
type ImageGrant = { siteId: string; meta: AttachmentMeta; epoch: number; expiresAt: number }
export type AttachmentImageGrantSnapshot = {
  reference: string
  siteId: string
  meta: AttachmentMeta
  expiresAt: number
}
const grants = new Map<string, ImageGrant>()
const references = new Map<string, string>()
let grantListener: ((snapshot: AttachmentImageGrantSnapshot) => void) | null = null

/** The desktop backend mirrors grants to main so image URLs survive a backend restart. */
export function setAttachmentImageGrantListener(
  listener: ((snapshot: AttachmentImageGrantSnapshot) => void) | null
): void {
  grantListener = listener
}

function evictOldestGrants(): void {
  while (grants.size >= MAX_GRANTS) {
    const oldest = grants.keys().next().value
    if (!oldest) {
      break
    }
    const grant = grants.get(oldest)
    grants.delete(oldest)
    if (grant) {
      references.delete(`${grant.siteId}::${grant.meta.id}`)
    }
  }
}

function revokeExpired(): void {
  for (const [reference, grant] of grants) {
    if (grant.expiresAt <= Date.now() || grant.epoch !== attachmentImagesEpoch(grant.siteId)) {
      grants.delete(reference)
      references.delete(`${grant.siteId}::${grant.meta.id}`)
    }
  }
}

export function registerAttachmentImageGrant(
  client: JiraClientForSite,
  meta: AttachmentMeta
): string {
  revokeExpired()
  const identity = `${client.site.id}::${meta.id}`
  const existing = references.get(identity)
  if (existing) {
    const grant = grants.get(existing)
    if (grant) {
      grant.meta = meta
      grant.expiresAt = Date.now() + GRANT_TTL_MS
      grantListener?.({
        reference: existing,
        siteId: client.site.id,
        meta,
        expiresAt: grant.expiresAt
      })
      return `${JIRA_IMAGE_SCHEME}://attachment/${existing}`
    }
  }
  evictOldestGrants()
  const reference = randomUUID()
  const expiresAt = Date.now() + GRANT_TTL_MS
  grants.set(reference, {
    siteId: client.site.id,
    meta,
    epoch: attachmentImagesEpoch(client.site.id),
    expiresAt
  })
  references.set(identity, reference)
  grantListener?.({ reference, siteId: client.site.id, meta, expiresAt })
  return `${JIRA_IMAGE_SCHEME}://attachment/${reference}`
}

/** Restores a grant a previous backend incarnation minted; main sends it only to a fresh grant table. */
export function restoreAttachmentImageGrant(snapshot: AttachmentImageGrantSnapshot): void {
  revokeExpired()
  // A site cleared in this backend (disconnect or reconnect) revokes every earlier reference too.
  if (
    snapshot.expiresAt <= Date.now() ||
    grants.has(snapshot.reference) ||
    attachmentImagesEpoch(snapshot.siteId) !== 0
  ) {
    return
  }
  evictOldestGrants()
  grants.set(snapshot.reference, {
    siteId: snapshot.siteId,
    meta: snapshot.meta,
    epoch: attachmentImagesEpoch(snapshot.siteId),
    expiresAt: Math.min(snapshot.expiresAt, Date.now() + GRANT_TTL_MS)
  })
  const identity = `${snapshot.siteId}::${snapshot.meta.id}`
  if (!references.has(identity)) {
    references.set(identity, snapshot.reference)
  }
}

export function attachmentImageGrant(reference: string): ImageGrant | null {
  revokeExpired()
  return grants.get(reference) ?? null
}

export function isAttachmentImageGrantCurrent(reference: string, grant: ImageGrant): boolean {
  return attachmentImageGrant(reference) === grant
}
