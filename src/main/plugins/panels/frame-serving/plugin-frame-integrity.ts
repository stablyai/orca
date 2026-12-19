import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { pathInsidePluginRoot } from '../../../../shared/plugins/artifacts/plugin-root-containment'
import { pluginPathSegmentError } from '../../../../shared/plugins/installation/plugin-path-safety'
import {
  readBoundedFileBytes,
  readContainedPluginArtifactBytes,
  resolvePathFromRealRoot
} from '../../artifacts/plugin-contained-artifact'
import { pluginTreeHashMatches } from '../../artifacts/plugin-content-integrity'
import { hashPluginTree } from '../../artifacts/plugin-content-hash'
import type { ValidDiscoveredPlugin } from '../../discovery/plugin-discovery'

/** How long one tree verification vouches for the sub-resources a document loads. */
const ASSET_VERIFICATION_REUSE_MS = 10_000
/** A real navigation re-verifies, but never more often than this per plugin tree. */
const NAVIGATION_REVERIFY_MIN_MS = 2_000

/** Per-file sha256 of a verified tree, keyed by `/`-separated path; null for mutable dev trees. */
export type PluginFrameFileDigests = ReadonlyMap<string, string> | null

/** Hashes the tree once and returns its per-file digests; throws when it no longer matches. */
export type PluginFrameTreeVerifier = (
  plugin: ValidDiscoveredPlugin
) => Promise<PluginFrameFileDigests>

export const verifyPluginFrameTree: PluginFrameTreeVerifier = async (plugin) => {
  if (plugin.contentHash === null) {
    return null
  }
  const fileDigests = new Map<string, string>()
  const tree = await hashPluginTree(plugin.rootDir, { fileDigests })
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  if (!pluginTreeHashMatches(tree.hash, plugin.contentHash)) {
    throw new Error(`content hash mismatch (expected ${plugin.contentHash}, got ${tree.hash})`)
  }
  return fileDigests
}

/**
 * One session's view of its plugin tree: a navigation re-verifies (at most every 2 s), anything
 * else reuses a check from the last 10 s, and concurrent requests share one hash.
 */
export function createPluginFrameIntegrity(
  verifyTree: PluginFrameTreeVerifier,
  now: () => number
): (plugin: ValidDiscoveredPlugin, isNavigation: boolean) => Promise<PluginFrameFileDigests> {
  const verified = new Map<string, { at: number; digests: PluginFrameFileDigests }>()
  const inFlight = new Map<string, Promise<PluginFrameFileDigests>>()
  return async (plugin, isNavigation) => {
    const identity = JSON.stringify([plugin.pluginKey, plugin.rootDir, plugin.contentHash])
    const last = verified.get(identity)
    const reuseMs = isNavigation ? NAVIGATION_REVERIFY_MIN_MS : ASSET_VERIFICATION_REUSE_MS
    if (last && now() - last.at < reuseMs) {
      return last.digests
    }
    let pending = inFlight.get(identity)
    if (!pending) {
      verified.delete(identity)
      pending = verifyTree(plugin).finally(() => inFlight.delete(identity))
      inFlight.set(identity, pending)
    }
    const digests = await pending
    verified.set(identity, { at: now(), digests })
    return digests
  }
}

function validPluginSegments(relativePath: string): string[] | null {
  if (relativePath.includes('\\')) {
    return null
  }
  const segments = relativePath.split('/')
  return segments.every((segment) => pluginPathSegmentError(segment) === null) ? segments : null
}

/** Same depth and normalized extension, blocking 8.3 short-name extension truncation. */
function sameAliasShape(requested: string, onDisk: string): boolean {
  if (requested.split('/').length !== onDisk.split('/').length) {
    return false
  }
  return (
    posix.extname(requested).normalize('NFC').toLowerCase() ===
    posix.extname(onDisk).normalize('NFC').toLowerCase()
  )
}

/** Installed plugins forbid symlinks; reject any segment inside `rootReal` that is one. */
async function assertNoSymlinkSegments(
  rootReal: string,
  segments: readonly string[]
): Promise<void> {
  let current = rootReal
  for (const segment of segments) {
    current = join(current, segment)
    const info = await lstat(current)
    if (info.isSymbolicLink()) {
      throw new Error('symlink not allowed in verified plugin')
    }
  }
}

/**
 * Resolves `relativePath` to its verified digest key and contained real path on disk.
 * Why the disk, not case folding: only it knows which spellings open a file on this volume.
 */
async function resolveVerifiedPluginArtifact(
  rootDir: string,
  digests: ReadonlyMap<string, string>,
  relativePath: string,
  maxBytes?: number,
  getRootReal?: () => Promise<string>
): Promise<{ verifiedPath: string; fileReal: string }> {
  const exact = digests.has(relativePath)
  const segments = exact ? null : validPluginSegments(relativePath)
  if (!exact && !segments) {
    throw new Error('changed since the plugin tree was verified')
  }
  const rootReal = await (getRootReal ? getRootReal() : realpath(resolve(rootDir)))
  if (segments) {
    await assertNoSymlinkSegments(rootReal, segments)
  }
  const fileReal = await resolvePathFromRealRoot(rootReal, rootReal, relativePath, 'file', maxBytes)
  if (exact) {
    return { verifiedPath: relativePath, fileReal }
  }
  const onDisk = pathInsidePluginRoot(rootReal, fileReal)?.replaceAll('\\', '/')
  if (onDisk === undefined || !digests.has(onDisk) || !sameAliasShape(relativePath, onDisk)) {
    throw new Error('changed since the plugin tree was verified')
  }
  return { verifiedPath: onDisk, fileReal }
}

/** The verified tree's name for the file the disk opens for `relativePath`, or null. */
export async function findVerifiedPluginPath(
  rootDir: string,
  digests: ReadonlyMap<string, string>,
  relativePath: string,
  getRootReal?: () => Promise<string>
): Promise<string | null> {
  if (digests.has(relativePath)) {
    return relativePath
  }
  try {
    const { verifiedPath } = await resolveVerifiedPluginArtifact(
      rootDir,
      digests,
      relativePath,
      undefined,
      getRootReal
    )
    return verifiedPath
  } catch {
    return null
  }
}

/** Check the bytes being served, since the file can change after the tree was verified. */
export async function readVerifiedPluginArtifact(
  rootDir: string,
  digests: PluginFrameFileDigests,
  relativePath: string,
  maxBytes: number
): Promise<{ bytes: Buffer; verifiedPath: string }> {
  if (digests === null) {
    return {
      bytes: await readContainedPluginArtifactBytes(rootDir, relativePath, maxBytes),
      verifiedPath: relativePath
    }
  }
  const { verifiedPath, fileReal } = await resolveVerifiedPluginArtifact(
    rootDir,
    digests,
    relativePath,
    maxBytes
  )
  const bytes = await readBoundedFileBytes(fileReal, maxBytes)
  if (createHash('sha256').update(bytes).digest('hex') !== digests.get(verifiedPath)) {
    throw new Error('changed since the plugin tree was verified')
  }
  return { bytes, verifiedPath }
}
