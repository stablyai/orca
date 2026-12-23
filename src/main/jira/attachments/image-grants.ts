import { randomUUID } from 'node:crypto'
import { JIRA_IMAGE_SCHEME } from '../../../shared/jira/jira-attachment-image'
import { attachmentImagesEpoch, imageInvalidationVersion } from './image-cache'
import type { JiraSite } from '../../../shared/jira/jira-types'
import type { AttachmentMeta } from './meta'
import type { JiraAvatarImageSource } from './avatar-image-source'

const GRANT_TTL_MS = 30 * 60_000
const MAX_GRANTS = 2048
export type JiraImageSource = (AttachmentMeta & { kind?: undefined }) | JiraAvatarImageSource
type ImageGrant = { siteId: string; meta: JiraImageSource; epoch: number; expiresAt: number }
export type AttachmentImageGrantSnapshot = {
  reference: string
  siteId: string
  meta: JiraImageSource
  expiresAt: number
}

type GrantPool = {
  grants: Map<string, ImageGrant>
  references: Map<string, string>
  nextExpiry: number
  version: number
}

function createGrantPool(): GrantPool {
  return {
    grants: new Map<string, ImageGrant>(),
    references: new Map<string, string>(),
    nextExpiry: Infinity,
    version: imageInvalidationVersion()
  }
}

const attachments = createGrantPool()
const avatars = createGrantPool()
let grantListener: ((snapshot: AttachmentImageGrantSnapshot) => void) | null = null

/** The desktop backend mirrors grants to main so image URLs survive a backend restart. */
export function setAttachmentImageGrantListener(
  listener: ((snapshot: AttachmentImageGrantSnapshot) => void) | null
): void {
  grantListener = listener
}

function poolFor(meta: JiraImageSource): GrantPool {
  return meta.kind === 'avatar' ? avatars : attachments
}

function isGrantLive(grant: ImageGrant): boolean {
  return grant.expiresAt > Date.now() && grant.epoch === attachmentImagesEpoch(grant.siteId)
}

function revokeGrant(reference: string, grant: ImageGrant): void {
  const { grants, references } = poolFor(grant.meta)
  grants.delete(reference)
  const identity = `${grant.siteId}::${grant.meta.id}`
  if (references.get(identity) === reference) {
    references.delete(identity)
  }
}

function makeRoom(pool: GrantPool): void {
  const { grants } = pool
  if (grants.size < MAX_GRANTS) {
    return
  }
  // Restored grants may arrive out of expiry order, and a reconnect invalidates a whole site.
  if (pool.version !== imageInvalidationVersion() || pool.nextExpiry <= Date.now()) {
    pool.version = imageInvalidationVersion()
    pool.nextExpiry = Infinity
    for (const [reference, grant] of grants) {
      if (!isGrantLive(grant)) {
        revokeGrant(reference, grant)
      } else {
        pool.nextExpiry = Math.min(pool.nextExpiry, grant.expiresAt)
      }
    }
  }
  if (grants.size >= MAX_GRANTS) {
    const oldest = grants.entries().next().value
    if (oldest) {
      revokeGrant(oldest[0], oldest[1])
    }
  }
}

export function registerAttachmentImageGrant(site: JiraSite, meta: JiraImageSource): string {
  const pool = poolFor(meta)
  const identity = `${site.id}::${meta.id}`
  const existing = pool.references.get(identity)
  const current = existing ? attachmentImageGrant(existing) : null
  const reference = current && existing ? existing : randomUUID()
  if (current) {
    pool.grants.delete(reference)
  } else {
    makeRoom(pool)
  }
  const expiresAt = Date.now() + GRANT_TTL_MS
  const grant = current ?? {
    siteId: site.id,
    meta,
    epoch: attachmentImagesEpoch(site.id),
    expiresAt
  }
  grant.meta = meta
  grant.expiresAt = expiresAt
  pool.nextExpiry = Math.min(pool.nextExpiry, expiresAt)
  pool.grants.set(reference, grant)
  pool.references.set(identity, reference)
  grantListener?.({ reference, siteId: site.id, meta, expiresAt })
  return `${JIRA_IMAGE_SCHEME}://attachment/${reference}`
}

function findGrant(reference: string): ImageGrant | undefined {
  return attachments.grants.get(reference) ?? avatars.grants.get(reference)
}

/** Restores a grant a previous backend incarnation minted; main sends it only to a fresh grant table. */
export function restoreAttachmentImageGrant(snapshot: AttachmentImageGrantSnapshot): void {
  // A site cleared in this backend (disconnect or reconnect) revokes every earlier reference too.
  if (
    snapshot.expiresAt <= Date.now() ||
    findGrant(snapshot.reference) ||
    attachmentImagesEpoch(snapshot.siteId) !== 0
  ) {
    return
  }
  const pool = poolFor(snapshot.meta)
  makeRoom(pool)
  const expiresAt = Math.min(snapshot.expiresAt, Date.now() + GRANT_TTL_MS)
  pool.nextExpiry = Math.min(pool.nextExpiry, expiresAt)
  pool.grants.set(snapshot.reference, {
    siteId: snapshot.siteId,
    meta: snapshot.meta,
    epoch: attachmentImagesEpoch(snapshot.siteId),
    expiresAt
  })
  const identity = `${snapshot.siteId}::${snapshot.meta.id}`
  if (!pool.references.has(identity)) {
    pool.references.set(identity, snapshot.reference)
  }
}

export function attachmentImageGrant(reference: string): ImageGrant | null {
  const grant = findGrant(reference)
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
