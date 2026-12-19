import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as paths from './antigravity-profile-paths'
import type { ScannedMirrorDir } from './antigravity-profile-scan'

export {
  DEFAULT_MIRROR_LIMITS,
  scanMirrorDirBounded,
  type MirrorBudget,
  type MirrorLimits,
  type MirrorScanContext,
  type ScannedMirrorDir,
  type ScannedMirrorEntry
} from './antigravity-profile-scan'

export type BridgeManifest = Record<string, string>

const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const MANIFEST_LINK_VALUE = 'symlink'
const sha256Hex = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const manifestPath = (dir: string) => join(dir, bridge.BRIDGE_MANIFEST_FILE)
const readRegular = (p: string) =>
  paths.readRegularNoFollowBounded(p, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(() => null)
const isValidManifestValue = (v: unknown): v is string =>
  typeof v === 'string' && (v === MANIFEST_LINK_VALUE || SHA256_HEX_RE.test(v))

/** Validates a canonical forward-slash relative path free of traversal and excluded segments. */
export function isCanonicalBridgeRelPath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) {
    return false
  }
  return relPath
    .split('/')
    .every(
      (part) =>
        part.length > 0 &&
        part !== '.' &&
        part !== '..' &&
        !/^[a-zA-Z]:/.test(part) &&
        !bridge.isExcludedAntigravityProfileName(part)
    )
}

/** Validates `relPath` as a strict canonical relative descendant beneath `relRoot`. */
export const isCanonicalSubtreeRelPath = (relPath: string, relRoot: string): boolean =>
  isCanonicalBridgeRelPath(relRoot) &&
  isCanonicalBridgeRelPath(relPath) &&
  relPath.startsWith(`${relRoot}/`)

async function inspectTarget(dir: string, relPath: string, relRoot?: string) {
  const valid = relRoot
    ? isCanonicalSubtreeRelPath(relPath, relRoot)
    : isCanonicalBridgeRelPath(relPath)
  if (!valid) {
    throw new paths.AntigravityProfilePathError(`Invalid bridge relative path: ${relPath}`)
  }
  const target = bridge.joinRel(dir, relPath)
  if (relRoot) {
    const rootDir = bridge.joinRel(dir, relRoot)
    if (target === rootDir || !isDescendantOrEqualExact(target, rootDir)) {
      throw new paths.AntigravityProfilePathError(`Bridge target escapes ${relRoot}: ${relPath}`)
    }
  }
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  const existing = await lstatIfPresent(target)
  return { target, existing, isRegular: Boolean(existing?.isFile() && !existing.isSymbolicLink()) }
}

export async function loadBridgeManifest(profileDir: string): Promise<BridgeManifest> {
  try {
    const p = manifestPath(profileDir)
    await paths.assertContainedNonSymlinkPath(profileDir, p)
    const entry = await lstatIfPresent(p)
    if (!entry || entry.isSymbolicLink() || !entry.isFile()) {
      return {}
    }
    const raw = await paths.readRegularNoFollowBounded(p, 512 * 1024)
    const obj: unknown = JSON.parse(raw.toString('utf8'))
    return obj && typeof obj === 'object' && !Array.isArray(obj)
      ? Object.fromEntries(
          Object.entries(obj).filter(
            (e): e is [string, string] =>
              isCanonicalBridgeRelPath(e[0]) && isValidManifestValue(e[1])
          )
        )
      : {}
  } catch {
    return {}
  }
}

export async function saveBridgeManifest(profileDir: string, manifest: BridgeManifest) {
  const p = manifestPath(profileDir)
  await paths.assertContainedNonSymlinkPath(profileDir, p)
  const entry = await lstatIfPresent(p)
  if (!entry || (!entry.isSymbolicLink() && entry.isFile())) {
    await paths.writeDurableFile(p, JSON.stringify(manifest), 0o600)
  }
}

/** Writes a managed copy inside `profileDir`, preserving unowned and user-edited regular files. */
export async function writeManagedCopy(
  dir: string,
  relPath: string,
  bytes: Buffer,
  mode: number,
  manifest: BridgeManifest
) {
  if (!isCanonicalBridgeRelPath(relPath)) {
    return
  }
  const { target, existing, isRegular } = await inspectTarget(dir, relPath)
  if (existing) {
    if (!isRegular) {
      return
    }
    const ownedHash = manifest[relPath]
    if (!ownedHash || !SHA256_HEX_RE.test(ownedHash)) {
      return
    }
    const cur = await readRegular(target)
    if (!cur || sha256Hex(cur) !== ownedHash) {
      return
    }
    const sameMode = process.platform === 'win32' || Number(existing.mode & 0o777n) === mode
    if (!cur.equals(bytes) || !sameMode) {
      await paths.mkdirPrivate(dirname(target))
      await paths.writeDurableFile(target, bytes, mode)
    }
    manifest[relPath] = sha256Hex(bytes)
    return
  }
  await paths.mkdirPrivate(dirname(target))
  await paths.writeDurableFile(target, bytes, mode)
  manifest[relPath] = sha256Hex(bytes)
}

/** Removes a managed copy ONLY if Orca owns its canonical key and its bytes are unmodified. */
export async function removeOwnedCopyIfUnmodified(
  dir: string,
  relPath: string,
  manifest: BridgeManifest,
  relRoot?: string
) {
  const valid = relRoot
    ? isCanonicalSubtreeRelPath(relPath, relRoot)
    : isCanonicalBridgeRelPath(relPath)
  if (!valid) {
    return
  }
  const expectedHash = manifest[relPath]
  if (!expectedHash || !SHA256_HEX_RE.test(expectedHash)) {
    return
  }
  const { target, existing, isRegular } = await inspectTarget(dir, relPath, relRoot)
  if (!existing) {
    delete manifest[relPath]
    return
  }
  if (!isRegular) {
    return
  }
  const cur = await readRegular(target)
  if (cur && sha256Hex(cur) === expectedHash) {
    await fs.rm(target, { force: true })
    delete manifest[relPath]
  }
}

async function detachRootDirLinkIfPresent(dir: string, relRoot: string): Promise<boolean> {
  const rootDst = bridge.joinRel(dir, relRoot)
  await paths.assertContainedNonSymlinkPath(dir, dirname(rootDst))
  const entry = await lstatIfPresent(rootDst)
  if (entry?.isSymbolicLink()) {
    await removeDirectoryLink(rootDst)
    return true
  }
  return !entry || entry.isDirectory()
}

/** Applies a scanned Windows mirror, preserving private/edited files and rejecting traversal keys. */
export async function applyScannedMirrorDir(
  dir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: BridgeManifest
) {
  if (scanned.status === 'error' || !(await detachRootDirLinkIfPresent(dir, relRoot))) {
    return
  }
  const seen = new Set<string>()
  for (const { relPath, bytes } of scanned.files) {
    if (bytes && isCanonicalSubtreeRelPath(relPath, relRoot)) {
      seen.add(relPath)
      await writeManagedCopy(dir, relPath, bytes, 0o600, manifest)
    }
  }
  if (scanned.status === 'absent' || scanned.status === 'rejected' || scanned.complete) {
    for (const rel of Object.keys(manifest)) {
      if (isCanonicalSubtreeRelPath(rel, relRoot) && !seen.has(rel) && !scanned.skipped.has(rel)) {
        await removeOwnedCopyIfUnmodified(dir, rel, manifest, relRoot)
      }
    }
  }
}

/** Applies a filtered POSIX per-file symlink tree; blocks unsafe descendants and preserves private files. */
export async function applyScannedPosixLinkDir(
  dir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: BridgeManifest,
  userGemini: string,
  platform: NodeJS.Platform
) {
  if (scanned.status === 'error' || !(await detachRootDirLinkIfPresent(dir, relRoot))) {
    return
  }
  const detachLink = async (rel: string) => {
    if (!isCanonicalSubtreeRelPath(rel, relRoot)) {
      return
    }
    const { target, existing } = await inspectTarget(dir, rel, relRoot)
    if (
      existing?.isSymbolicLink() &&
      (manifest[rel] === MANIFEST_LINK_VALUE ||
        (await bridge.linkPointsTo(target, bridge.joinRel(userGemini, rel), platform)))
    ) {
      await fs.unlink(target)
    }
    if (manifest[rel] === MANIFEST_LINK_VALUE) {
      delete manifest[rel]
    }
  }
  const seen = new Set<string>()
  for (const { relPath, srcPath, realPath } of scanned.files) {
    if (!isCanonicalSubtreeRelPath(relPath, relRoot)) {
      continue
    }
    seen.add(relPath)
    const linked = await bridge.syncValidatedPosixFileLink(
      dir,
      bridge.joinRel(dir, relPath),
      srcPath,
      { status: 'ok', kind: 'file', realPath, info: undefined as never },
      platform
    )
    if (linked) {
      manifest[relPath] = MANIFEST_LINK_VALUE
    }
  }
  for (const rel of scanned.rejected) {
    await detachLink(rel)
  }
  const rejectedPrefixes = [...scanned.rejected].map((r) => `${r}/`)
  const pruneAll = scanned.status === 'absent' || scanned.status === 'rejected' || scanned.complete
  for (const rel of Object.keys(manifest)) {
    if (manifest[rel] !== MANIFEST_LINK_VALUE || !isCanonicalSubtreeRelPath(rel, relRoot)) {
      continue
    }
    const underRejected = rejectedPrefixes.some((p) => rel.startsWith(p))
    if (underRejected || (pruneAll && !seen.has(rel) && !scanned.skipped.has(rel))) {
      await detachLink(rel)
    }
  }
}
