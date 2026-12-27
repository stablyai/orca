import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, open } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import {
  ARTIFACT_MAX_CONTENT_BYTES,
  type ArtifactUpdateSource,
  type ArtifactUpdateTarget,
  type ArtifactWriteRequest
} from '#shared/artifacts/artifacts'
import { isBinaryBuffer } from '#shared/file-preview/binary-buffer'
import { WriteRequest } from '#shared/rpc-contract/artifacts/artifacts-params'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../filesystem/access/automatic-load-path-text'
import { isWindowsReservedDeviceName } from '../filesystem/windows-entry-name'
import type { ArtifactAuthContext } from './artifact-cloud-auth-context'
import { hasArtifactCreateIntent } from './artifact-create-intent-store'
import { findArtifactUpdateSource } from './artifact-share-record-store'
import type { ArtifactShareRecord } from './artifact-share-record-retention'

function sourceRevision(
  target: ArtifactUpdateTarget,
  path: string,
  stat: BigIntStats,
  auth: ArtifactAuthContext,
  lifecycle: string
): string {
  const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  return createHash('sha256')
    .update(
      JSON.stringify([
        auth.profileId,
        auth.scope,
        lifecycle,
        path,
        target.slug,
        target.shareUrl,
        identity
      ])
    )
    .digest('hex')
}

export async function inspectArtifactSource(
  target: ArtifactUpdateTarget,
  auth: ArtifactAuthContext,
  userDataPath: string,
  authorize: ((path: string) => Promise<string>) | undefined
): Promise<{
  source: ArtifactUpdateSource
  record: ArtifactShareRecord
  lifecycle: string
} | null> {
  if (!authorize) {
    return null
  }
  const match = await findArtifactUpdateSource(auth.profileId, userDataPath, auth.scope, target)
  if (!match) {
    return null
  }
  const { path, record, lifecycle } = match
  if (
    !path ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    isNetworkSharePath(path) ||
    isDeviceNamespacePath(path) ||
    isWindowsReservedDeviceName(path) ||
    (process.platform === 'win32' && path.slice(2).includes(':')) ||
    !/\.(html?|mdx?|markdown)$/i.test(path)
  ) {
    return null
  }
  // A share key is not a file grant. Refuse aliases, including redirected parent directories.
  if ((await authorize(path).catch(() => null)) !== path) {
    return null
  }
  const stat = await lstat(path, { bigint: true }).catch(() => null)
  if (!stat?.isFile() || stat.size === 0n || stat.size > ARTIFACT_MAX_CONTENT_BYTES) {
    return null
  }
  try {
    await access(path, constants.R_OK)
  } catch {
    return null
  }
  if (await hasArtifactCreateIntent(auth.profileId, userDataPath, path, auth.scope)) {
    return null
  }
  const revision = sourceRevision(target, path, stat, auth, lifecycle)
  return {
    source: { slug: target.slug, shareUrl: target.shareUrl, sourceKey: path, revision },
    record,
    lifecycle
  }
}

export async function readConfirmedArtifact(
  source: ArtifactUpdateSource,
  auth: ArtifactAuthContext,
  userDataPath: string,
  authorize: ((path: string) => Promise<string>) | undefined
): Promise<{ request: ArtifactWriteRequest; record: ArtifactShareRecord }> {
  const changed = new Error('The saved file or shared link changed. Reopen the menu and try again.')
  const current = await inspectArtifactSource(source, auth, userDataPath, authorize)
  if (
    !current ||
    current.source.sourceKey !== source.sourceKey ||
    current.source.revision !== source.revision
  ) {
    throw changed
  }
  const path = current.source.sourceKey
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    if (
      !stat.isFile() ||
      sourceRevision(source, path, stat, auth, current.lifecycle) !== source.revision
    ) {
      throw changed
    }
    const bytes = Buffer.allocUnsafe(Number(stat.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null)
      if (!bytesRead) {
        throw changed
      }
      offset += bytesRead
    }
    if (isBinaryBuffer(bytes)) {
      throw new Error('The saved file is not a text document.')
    }
    const latest = await inspectArtifactSource(source, auth, userDataPath, authorize)
    if (
      !latest ||
      latest.source.revision !== source.revision ||
      sourceRevision(source, path, await file.stat({ bigint: true }), auth, latest.lifecycle) !==
        source.revision
    ) {
      throw changed
    }
    const request = WriteRequest.parse({
      sourceKey: path,
      fileName: basename(path),
      contentType: /\.html?$/i.test(path) ? 'text/html' : 'text/markdown',
      content: new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    })
    return { request, record: latest.record }
  } finally {
    await file.close()
  }
}
