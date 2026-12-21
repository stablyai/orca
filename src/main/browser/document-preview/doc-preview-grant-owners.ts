import { onDocPreviewGrantRevoked, revokeDocPreviewGrant } from './doc-preview-grant-registry'

const ownerWebContentsByGrantId = new Map<string, number>()
const grantIdsByWebContentsId = new Map<number, Set<string>>()
let revocationCleanupRegistered = false

function detachGrantOwner(grantId: string): void {
  const webContentsId = ownerWebContentsByGrantId.get(grantId)
  if (webContentsId === undefined) {
    return
  }
  ownerWebContentsByGrantId.delete(grantId)
  const owned = grantIdsByWebContentsId.get(webContentsId)
  if (owned) {
    owned.delete(grantId)
    if (owned.size === 0) {
      grantIdsByWebContentsId.delete(webContentsId)
    }
  }
}

/** Track which host WebContents minted a doc-preview grant so reload/destroy revokes only its grants (F10). */
export function trackDocPreviewGrantOwner(grantId: string, webContentsId: number): void {
  if (!revocationCleanupRegistered) {
    revocationCleanupRegistered = true
    onDocPreviewGrantRevoked((grant) => detachGrantOwner(grant.id))
  }
  detachGrantOwner(grantId)
  ownerWebContentsByGrantId.set(grantId, webContentsId)
  let owned = grantIdsByWebContentsId.get(webContentsId)
  if (!owned) {
    owned = new Set()
    grantIdsByWebContentsId.set(webContentsId, owned)
  }
  owned.add(grantId)
}

/** The host WebContents that minted a live grant; undefined once it is revoked. */
export function getDocPreviewGrantOwnerWebContentsId(grantId: string): number | undefined {
  return ownerWebContentsByGrantId.get(grantId)
}

/** Revoke every doc-preview grant minted by `webContentsId`, leaving other full windows intact. */
export function revokeDocPreviewGrantsForWebContents(webContentsId: number): void {
  const owned = grantIdsByWebContentsId.get(webContentsId)
  if (!owned) {
    return
  }
  const grantIds = [...owned]
  grantIdsByWebContentsId.delete(webContentsId)
  for (const grantId of grantIds) {
    ownerWebContentsByGrantId.delete(grantId)
    revokeDocPreviewGrant(grantId)
  }
}
