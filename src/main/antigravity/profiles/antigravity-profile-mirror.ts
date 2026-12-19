import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import {
  BRIDGE_MANIFEST_FILE,
  isExcludedAntigravityProfileName,
  joinRel,
  mkdirPrivate,
  readRegularNoFollowBounded,
  readValidatedExternalFile,
  validateExternalSource
} from './antigravity-profile-bridge'
import * as paths from './antigravity-profile-paths'

export const DEFAULT_MIRROR_LIMITS = {
  maxDepth: 8,
  maxFiles: 500,
  maxBytes: 16 * 1024 * 1024,
  maxDirs: 256,
  maxEntries: 2_000
} as const
export type MirrorLimits = Partial<Record<keyof typeof DEFAULT_MIRROR_LIMITS, number>>
export type BridgeManifest = Record<string, string>
export type MirrorBudget = {
  files: number
  bytes: number
  visitedDirs: number
  visitedEntries: number
  exhausted: boolean
}
export type ScannedMirrorDir = {
  status: 'absent' | 'error' | 'ok'
  files: { relPath: string; bytes: Buffer }[]
  skipped: Set<string>
  exhausted: boolean
  hadReadError: boolean
  warnings: string[]
}

const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export async function loadBridgeManifest(profileDir: string): Promise<BridgeManifest> {
  try {
    const raw = await readRegularNoFollowBounded(join(profileDir, BRIDGE_MANIFEST_FILE), 512 * 1024)
    const parsed = JSON.parse(raw.toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string')
    )
  } catch {
    return {}
  }
}

export async function saveBridgeManifest(
  profileDir: string,
  manifest: BridgeManifest
): Promise<void> {
  const p = join(profileDir, BRIDGE_MANIFEST_FILE)
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(p))
  if (!(await lstatIfPresent(p))?.isDirectory()) {
    await writeFileDurable(durableWriteTempPath(p), p, JSON.stringify(manifest), 0o600)
  }
}

/** Writes a managed copy inside `profileDir` and records its hash in `manifest`. */
export async function writeManagedCopy(
  profileDir: string,
  relPath: string,
  bytes: Buffer,
  mode: number,
  manifest: BridgeManifest
): Promise<void> {
  const target = joinRel(profileDir, relPath)
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(target))
  const existing = await lstatIfPresent(target)
  if (existing && !existing.isSymbolicLink() && !existing.isFile()) {
    return
  }
  const hash = sha256Hex(bytes)
  const sameContent =
    existing?.isFile() &&
    !existing.isSymbolicLink() &&
    Number(existing.size) === bytes.length &&
    (
      await readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(() => null)
    )?.equals(bytes)
  const sameMode =
    process.platform === 'win32' || (Boolean(existing) && Number(existing!.mode & 0o777n) === mode)
  if (!sameContent || !sameMode) {
    await mkdirPrivate(dirname(target))
    await writeFileDurable(durableWriteTempPath(target), target, bytes, mode)
  }
  manifest[relPath] = hash
}

/** Removes a managed copy ONLY if Orca wrote it and the user has not modified it. */
export async function removeOwnedCopyIfUnmodified(
  profileDir: string,
  relPath: string,
  manifest: BridgeManifest
): Promise<void> {
  const expectedHash = manifest[relPath]
  if (!expectedHash) {
    return
  }
  const target = joinRel(profileDir, relPath)
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(target))
  const existing = await lstatIfPresent(target)
  if (existing?.isFile() && !existing.isSymbolicLink()) {
    const cur = await readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(
      () => null
    )
    if (cur && sha256Hex(cur) === expectedHash) {
      await fs.rm(target, { force: true })
    }
  }
  delete manifest[relPath]
}

/** Scans an external directory once with cycle detection and strict visit/file/byte caps. */
export async function scanMirrorDirBounded(
  realGemini: string | null,
  relRoot: string,
  srcRoot: string,
  budget: MirrorBudget,
  platform: NodeJS.Platform,
  limits?: MirrorLimits
): Promise<ScannedMirrorDir> {
  const cap = { ...DEFAULT_MIRROR_LIMITS, ...limits }
  const out: ScannedMirrorDir = {
    status: 'absent',
    files: [],
    skipped: new Set(),
    exhausted: false,
    hadReadError: false,
    warnings: []
  }
  const rootCheck = await validateExternalSource(realGemini, srcRoot, 'dir')
  if (rootCheck.status !== 'ok') {
    if (rootCheck.status !== 'absent') {
      out.status = 'error'
      out.hadReadError = true
      out.warnings.push(
        rootCheck.status === 'rejected'
          ? rootCheck.reason
          : rootCheck.error instanceof Error
            ? rootCheck.error.message
            : String(rootCheck.error)
      )
    }
    return out
  }
  out.status = 'ok'
  const visitedRealDirs = new Set<string>()
  const walk = async (relDir: string, srcDir: string, realSrcDir: string, depth: number) => {
    if (budget.exhausted || depth > cap.maxDepth || budget.visitedDirs >= cap.maxDirs) {
      budget.exhausted = true
      return
    }
    const realKey = platform === 'win32' ? realSrcDir.toLowerCase() : realSrcDir
    if (visitedRealDirs.has(realKey)) {
      return
    }
    visitedRealDirs.add(realKey)
    budget.visitedDirs += 1
    let names: string[]
    try {
      names = await fs.readdir(srcDir)
    } catch (error) {
      out.hadReadError = true
      out.warnings.push(error instanceof Error ? error.message : String(error))
      return
    }
    for (const name of names) {
      if (budget.exhausted || ++budget.visitedEntries > cap.maxEntries) {
        budget.exhausted = true
        break
      }
      if (isExcludedAntigravityProfileName(name)) {
        continue
      }
      const [childRel, childSrc] = [`${relDir}/${name}`, join(srcDir, name)]
      const checked = await validateExternalSource(realGemini, childSrc, 'any')
      if (checked.status !== 'ok') {
        if (checked.status !== 'absent') {
          out.skipped.add(childRel)
          out.hadReadError ||= checked.status === 'error'
        }
        continue
      }
      if (checked.kind === 'dir') {
        await walk(childRel, childSrc, checked.realPath, depth + 1)
      } else if (checked.info.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
        out.skipped.add(childRel)
      } else if (budget.files >= cap.maxFiles || budget.bytes + checked.info.size > cap.maxBytes) {
        budget.exhausted = true
        break
      } else {
        const read = await readValidatedExternalFile(realGemini, childSrc)
        if (read.status === 'ok') {
          budget.files += 1
          budget.bytes += read.bytes.length
          out.files.push({ relPath: childRel, bytes: read.bytes })
        } else if (read.status !== 'absent') {
          out.skipped.add(childRel)
          out.hadReadError ||= read.status === 'error'
        }
      }
    }
  }
  await walk(relRoot, srcRoot, rootCheck.realPath, 0)
  out.exhausted = budget.exhausted
  return out
}

/** Applies a scanned mirror into `profileDir`, preserving private files and untouched entries on errors/exhaustion. */
export async function applyScannedMirrorDir(
  profileDir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: BridgeManifest
): Promise<void> {
  if (scanned.status === 'error') {
    return
  }
  const prefix = `${relRoot}/`
  const seen = new Set<string>()
  for (const file of scanned.files) {
    seen.add(file.relPath)
    await writeManagedCopy(profileDir, file.relPath, file.bytes, 0o600, manifest)
  }
  if (scanned.status === 'absent' || (!scanned.exhausted && !scanned.hadReadError)) {
    for (const rel of Object.keys(manifest).filter((k) => k.startsWith(prefix))) {
      if (!seen.has(rel) && !scanned.skipped.has(rel)) {
        await removeOwnedCopyIfUnmodified(profileDir, rel, manifest)
      }
    }
  }
}
