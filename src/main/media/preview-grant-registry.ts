import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import type { WebContents } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'
import { MEDIA_PREVIEW_SCHEME } from '#shared/file-preview/media-preview-scheme'
import { PREVIEW_RANGE_VERSION_CHANGED_MESSAGE } from '#shared/file-preview/preview-range-read-limit'
import { isDocumentPreview, type FilePreview } from '#shared/file-preview/file-preview-kind'
import type { RemoteFilePreviewAddress } from '#shared/file-preview/remote-file-preview-address'
import { abortWhenRendererGone } from '../ipc/renderer-requests/renderer-lifetime-abort'
import {
  RemotePreviewGrantLapsedError,
  renewRemotePreviewGrant,
  statRemotePreviewFile,
  type GrantedRemoteFilePreviewAddress,
  type RemotePreviewFileSnapshot
} from './remote-file-preview-reader'

export type LocalPreviewTarget = {
  filePath: string
  connectionId?: string
  access?: LocalFileAccess
}
export type RemotePreviewTarget = { remote: RemoteFilePreviewAddress }
export type PreviewTarget = LocalPreviewTarget | RemotePreviewTarget
export type PreviewGrant = {
  target: PreviewTarget
  store: Store
  preview: FilePreview
  mimeType: string
  senderId: number
  key: string
  // Why: a reload re-mints unchanged files; a new URL would restart their viewers.
  minted?: { revision: string; version: RemotePreviewFileSnapshot }
  // Why: a seek or prefetch burst opens several ranges at once; one stat answers all of them.
  stat?: { at: number; version: Promise<RemotePreviewVersion> }
  // Why: likewise one renewal answers a burst that found a granted file's grant lapsed.
  renewal?: Promise<RemoteFilePreviewAddress>
}
/** A remote file's version together with the address that saw it. */
export type RemotePreviewVersion = {
  remote: RemoteFilePreviewAddress
  snapshot: RemotePreviewFileSnapshot
}
export type PreviewUrl = {
  content: string
  isBinary: true
  mimeType: string
  mediaUrl: string
  // Images and PDFs: the editor's selector for its document viewers, as base64 previews set it.
  isImage?: true
  size?: number
}

const REMOTE_STAT_REUSE_MS = 1_000
export const grants = new Map<string, PreviewGrant>()
const senders = new Map<number, Map<string, string>>()

export type PreviewSender = Pick<WebContents, 'id' | 'on' | 'removeListener'>

export function mintPreviewUrl(
  sender: PreviewSender,
  target: PreviewTarget,
  store: Store,
  preview: FilePreview,
  snapshot?: RemotePreviewFileSnapshot
): PreviewUrl {
  const { mimeType } = preview
  let owned = senders.get(sender.id)
  if (!owned) {
    owned = new Map()
    senders.set(sender.id, owned)
    const lifetime = abortWhenRendererGone(sender)
    const entries = owned
    lifetime.signal.addEventListener(
      'abort',
      () => {
        for (const token of entries.values()) {
          grants.delete(token)
        }
        senders.delete(sender.id)
        lifetime.dispose()
      },
      { once: true }
    )
  }
  // A retargeted link re-mints as its new kind, never as the old grant's type.
  const key = JSON.stringify([target, mimeType])
  let token = owned.get(key)
  if (!token || !grants.has(token)) {
    token = randomUUID()
    owned.set(key, token)
    grants.set(token, { target, store, preview, mimeType, senderId: sender.id, key })
  }
  const grant = grants.get(token)
  if (grant && snapshot && 'remote' in target) {
    // A reload re-mints the same token; its fresh stat must replace a cached older size.
    grant.stat = { at: Date.now(), version: Promise.resolve({ remote: target.remote, snapshot }) }
  }
  const revision =
    grant && snapshot && grant.minted && sameFileVersion(grant.minted.version, snapshot)
      ? grant.minted.revision
      : randomUUID()
  if (grant) {
    grant.minted = snapshot ? { revision, version: snapshot } : undefined
  }
  return {
    content: '',
    isBinary: true,
    mimeType,
    mediaUrl: `${MEDIA_PREVIEW_SCHEME}://file/${token}?revision=${revision}`,
    ...(isDocumentPreview(preview) ? { isImage: true as const } : {}),
    ...(snapshot ? { size: snapshot.size } : {})
  }
}

/** Clears the cached revision after a failed read only if the grant still holds that revision. */
export function clearMintedPreviewRevision(
  grant: PreviewGrant,
  revision: string | undefined
): void {
  if (revision !== undefined && grant.minted?.revision === revision) {
    grant.minted = undefined
  }
}

export function revokeGrant(token: string): void {
  const grant = grants.get(token)
  if (!grant) {
    return
  }
  grants.delete(token)
  const owned = senders.get(grant.senderId)
  if (owned?.get(grant.key) === token) {
    owned.delete(grant.key)
  }
}

/** Removing a paired runtime ends every preview it backs. */
export function revokeRemoteFilePreviewGrants(environmentId: string): void {
  for (const [token, grant] of grants) {
    if ('remote' in grant.target && grant.target.remote.environmentId === environmentId) {
      revokeGrant(token)
    }
  }
}

/** `fresh` skips the reused stat, for a caller that pins its later reads to this version. */
export function remotePreviewVersion(
  grant: PreviewGrant,
  fresh = false
): Promise<RemotePreviewVersion> {
  const now = Date.now()
  if (fresh || !grant.stat || now - grant.stat.at > REMOTE_STAT_REUSE_MS) {
    // Not tied to one request's abort: other ranges in the burst may be waiting on it.
    const signal = new AbortController().signal
    const version = callRemotePreview(grant, async (remote) => ({
      remote,
      snapshot: await statRemotePreviewFile(remote, signal)
    }))
    const stat = { at: now, version }
    grant.stat = stat
    version.catch(() => {
      if (grant.stat === stat) {
        grant.stat = undefined
      }
    })
  }
  return grant.stat.version
}

/** The grant behind an orca-media URL, only for the renderer that minted it. */
export function previewGrantForSender(
  url: string,
  senderId: number
): { token: string; grant: PreviewGrant; revision: string | null } | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const token =
    parsed.protocol === `${MEDIA_PREVIEW_SCHEME}:` && parsed.hostname === 'file'
      ? parsed.pathname.slice(1)
      : ''
  const grant = grants.get(token)
  return grant && grant.senderId === senderId
    ? { token, grant, revision: parsed.searchParams.get('revision') }
    : null
}

/** An explicit reload must restart its viewer even when the file looks unchanged. */
export function forgetPreviewRevision(url: string, senderId: number): void {
  const found = previewGrantForSender(url, senderId)
  if (found) {
    clearMintedPreviewRevision(found.grant, found.revision ?? found.grant.minted?.revision)
  }
}

function currentRemote(grant: PreviewGrant): RemoteFilePreviewAddress {
  if (!('remote' in grant.target)) {
    throw new Error('Preview is not a remote file')
  }
  return grant.target.remote
}

/** The granted address a lapsed-grant refusal names, or null for any other failure. */
function lapsedGrant(
  error: unknown,
  remote: RemoteFilePreviewAddress
): GrantedRemoteFilePreviewAddress | null {
  return error instanceof RemotePreviewGrantLapsedError && remote.grantId !== undefined
    ? remote
    : null
}

/**
 * Runs one host call for a remote preview on its current address. A paused or reconnected viewer
 * outlives its grant, so a lapsed one is renewed once, as the editor's reads do.
 */
async function callRemotePreview<T>(
  grant: PreviewGrant,
  call: (remote: RemoteFilePreviewAddress) => Promise<T>
): Promise<T> {
  const remote = currentRemote(grant)
  try {
    return await call(remote)
  } catch (error) {
    const lapsed = lapsedGrant(error, remote)
    if (!lapsed) {
      throw error
    }
    return call(await renewedRemoteTarget(grant, lapsed))
  }
}

export type RemotePreviewReader = <T>(
  call: (remote: RemoteFilePreviewAddress) => Promise<T>
) => Promise<T>

/**
 * Host calls for one response that serves `served`: they stay on the grant that saw that version
 * and move to a renewed one only while it still sees the same version, so a rewritten file never
 * splices into a response.
 */
export function remotePreviewReader(
  grant: PreviewGrant,
  served: RemotePreviewVersion
): RemotePreviewReader {
  let remote = served.remote
  return async (call) => {
    const pinned = remote
    try {
      return await call(pinned)
    } catch (error) {
      const lapsed = lapsedGrant(error, pinned)
      if (!lapsed) {
        throw error
      }
      const renewed = await renewedRemoteTarget(grant, lapsed)
      const renewedSnapshot = await statRemotePreviewFile(renewed, new AbortController().signal)
      if (!sameFileVersion(renewedSnapshot, served.snapshot)) {
        throw new Error(PREVIEW_RANGE_VERSION_CHANGED_MESSAGE)
      }
      remote = renewed
      return call(renewed)
    }
  }
}

export function localPreviewVersionKey(
  stats: Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>
): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`
}

export function remotePreviewVersionKey({ size, mtime, ctime }: RemotePreviewFileSnapshot): string {
  return `${size}:${mtime}:${ctime ?? ''}`
}

function sameFileVersion(a: RemotePreviewFileSnapshot, b: RemotePreviewFileSnapshot): boolean {
  return a.size === b.size && a.mtime === b.mtime && a.ctime === b.ctime
}

/** The preview's address under a fresh grant, shared by every request that found the old one lapsed. */
function renewedRemoteTarget(
  grant: PreviewGrant,
  lapsed: GrantedRemoteFilePreviewAddress
): Promise<RemoteFilePreviewAddress> {
  const current = 'remote' in grant.target ? grant.target.remote : null
  if (current && current.grantId !== lapsed.grantId) {
    return Promise.resolve(current)
  }
  if (!grant.renewal) {
    const renewal: Promise<RemoteFilePreviewAddress> = renewRemotePreviewGrant(
      lapsed,
      new AbortController().signal
    )
      .then((remote) => {
        grant.target = { remote }
        grant.stat = undefined
        return remote
      })
      .finally(() => {
        if (grant.renewal === renewal) {
          grant.renewal = undefined
        }
      })
    grant.renewal = renewal
  }
  return grant.renewal
}
