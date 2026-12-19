import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as paths from './antigravity-profile-paths'
import type { ScannedMirrorDir } from './antigravity-profile-scan'

export * from './antigravity-profile-scan'
export type BridgeManifest = Record<string, string>

const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const INVALID_SEG_RE = /^(?:\.\.?$|[a-zA-Z]:)/
const MANIFEST_LINK_VALUE = 'symlink'
const sha256Hex = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const readRegular = (p: string) =>
  paths.readRegularNoFollowBounded(p, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(() => null)
const isOwnedHash = (v: unknown): v is string => typeof v === 'string' && SHA256_HEX_RE.test(v)
const isValidManifestValue = (v: unknown): v is string =>
  v === MANIFEST_LINK_VALUE || isOwnedHash(v)

const badSeg = (p: string) =>
  !p || INVALID_SEG_RE.test(p) || bridge.isExcludedAntigravityProfileName(p)
export const isCanonicalBridgeRelPath = (rel: string): boolean =>
  Boolean(rel) && !/[\0\\]/.test(rel) && !rel.split('/').some(badSeg)
export const isCanonicalSubtreeRelPath = (rel: string, relRoot: string): boolean =>
  isCanonicalBridgeRelPath(relRoot) &&
  isCanonicalBridgeRelPath(rel) &&
  rel.startsWith(`${relRoot}/`)
const isValidRel = (rel: string, relRoot?: string) =>
  relRoot ? isCanonicalSubtreeRelPath(rel, relRoot) : isCanonicalBridgeRelPath(rel)

async function inspectTarget(dir: string, rel: string, relRoot?: string) {
  if (!isValidRel(rel, relRoot)) {
    throw new paths.AntigravityProfilePathError(`Invalid bridge relative path: ${rel}`)
  }
  const target = bridge.joinRel(dir, rel)
  if (relRoot) {
    const rootDir = bridge.joinRel(dir, relRoot)
    if (target === rootDir || !isDescendantOrEqualExact(target, rootDir)) {
      throw new paths.AntigravityProfilePathError(`Bridge target escapes ${relRoot}: ${rel}`)
    }
  }
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  const existing = await lstatIfPresent(target)
  return { target, existing, isRegular: Boolean(existing?.isFile() && !existing.isSymbolicLink()) }
}

async function statManifest(profileDir: string) {
  const p = join(profileDir, bridge.BRIDGE_MANIFEST_FILE)
  await paths.assertContainedNonSymlinkPath(profileDir, p)
  const entry = await lstatIfPresent(p)
  return { p, entry, isRegular: Boolean(entry?.isFile() && !entry.isSymbolicLink()) }
}

export async function loadBridgeManifest(profileDir: string): Promise<BridgeManifest> {
  try {
    const { p, isRegular } = await statManifest(profileDir)
    if (!isRegular) {
      return {}
    }
    const obj: unknown = JSON.parse(
      (await paths.readRegularNoFollowBounded(p, 512 * 1024)).toString('utf8')
    )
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
  const { p, entry, isRegular } = await statManifest(profileDir)
  if (!entry || isRegular) {
    await paths.writeDurableFile(p, JSON.stringify(manifest), 0o600)
  }
}

/** Writes a managed copy inside `profileDir`, preserving unowned and user-edited regular files. */
export async function writeManagedCopy(
  dir: string,
  rel: string,
  bytes: Buffer,
  mode: number,
  manifest: BridgeManifest
) {
  if (!isCanonicalBridgeRelPath(rel)) {
    return
  }
  const { target, existing, isRegular } = await inspectTarget(dir, rel)
  if (existing) {
    const ownedHash = manifest[rel]
    if (!isRegular || !isOwnedHash(ownedHash)) {
      return
    }
    const cur = await readRegular(target)
    if (!cur || sha256Hex(cur) !== ownedHash) {
      return
    }
    const sameMode = process.platform === 'win32' || Number(existing.mode & 0o777n) === mode
    if (cur.equals(bytes) && sameMode) {
      return
    }
  }
  await paths.mkdirPrivate(dirname(target))
  await paths.writeDurableFile(target, bytes, mode)
  manifest[rel] = sha256Hex(bytes)
}

/** Removes a managed copy ONLY if Orca owns its canonical key and its bytes are unmodified. */
export async function removeOwnedCopyIfUnmodified(
  dir: string,
  rel: string,
  manifest: BridgeManifest,
  relRoot?: string
) {
  const expectedHash = isValidRel(rel, relRoot) ? manifest[rel] : undefined
  if (!isOwnedHash(expectedHash)) {
    return
  }
  const { target, existing, isRegular } = await inspectTarget(dir, rel, relRoot)
  if (!existing) {
    delete manifest[rel]
    return
  }
  const cur = isRegular ? await readRegular(target) : null
  if (cur && sha256Hex(cur) === expectedHash) {
    await fs.rm(target, { force: true })
    delete manifest[rel]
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
  if (scanned.status !== 'ok' || scanned.complete) {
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
    const owned = manifest[rel] === MANIFEST_LINK_VALUE
    if (
      existing?.isSymbolicLink() &&
      (owned || (await bridge.linkPointsTo(target, bridge.joinRel(userGemini, rel), platform)))
    ) {
      await fs.unlink(target)
    }
    if (owned) {
      delete manifest[rel]
    }
  }
  const seen = new Set<string>()
  for (const { relPath, srcPath, realPath } of scanned.files) {
    if (!isCanonicalSubtreeRelPath(relPath, relRoot)) {
      continue
    }
    seen.add(relPath)
    if (
      await bridge.syncValidatedPosixFileLink(
        dir,
        bridge.joinRel(dir, relPath),
        srcPath,
        { status: 'ok', kind: 'file', realPath, info: undefined as never },
        platform
      )
    ) {
      manifest[relPath] = MANIFEST_LINK_VALUE
    }
  }
  for (const rel of scanned.rejected) {
    await detachLink(rel)
  }
  const rejectedPrefixes = [...scanned.rejected].map((r) => `${r}/`)
  const pruneAll = scanned.status !== 'ok' || scanned.complete
  for (const rel of Object.keys(manifest)) {
    if (
      manifest[rel] === MANIFEST_LINK_VALUE &&
      isCanonicalSubtreeRelPath(rel, relRoot) &&
      (rejectedPrefixes.some((p) => rel.startsWith(p)) ||
        (pruneAll && !seen.has(rel) && !scanned.skipped.has(rel)))
    ) {
      await detachLink(rel)
    }
  }
}
