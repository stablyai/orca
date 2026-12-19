import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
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
export type MirrorScanContext = {
  realGemini: string | null
  budget: MirrorBudget
  platform: NodeJS.Platform
  limits?: MirrorLimits
}
export type ScannedMirrorDir = {
  status: 'absent' | 'error' | 'ok'
  files: { relPath: string; bytes: Buffer }[]
  skipped: Set<string>
  complete: boolean
  warnings: string[]
}

const sha256Hex = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const manifestPath = (dir: string) => join(dir, bridge.BRIDGE_MANIFEST_FILE)
const readRegular = (p: string) =>
  paths.readRegularNoFollowBounded(p, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(() => null)

async function inspectTarget(dir: string, relPath: string) {
  const target = bridge.joinRel(dir, relPath)
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  const existing = await lstatIfPresent(target)
  return { target, existing, isRegular: Boolean(existing?.isFile() && !existing.isSymbolicLink()) }
}

export async function loadBridgeManifest(profileDir: string): Promise<BridgeManifest> {
  try {
    const raw = await paths.readRegularNoFollowBounded(manifestPath(profileDir), 512 * 1024)
    const obj: unknown = JSON.parse(raw.toString('utf8'))
    return obj && typeof obj === 'object' && !Array.isArray(obj)
      ? Object.fromEntries(
          Object.entries(obj).filter((e): e is [string, string] => typeof e[1] === 'string')
        )
      : {}
  } catch {
    return {}
  }
}

export async function saveBridgeManifest(profileDir: string, manifest: BridgeManifest) {
  const p = manifestPath(profileDir)
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(p))
  if (!(await lstatIfPresent(p))?.isDirectory()) {
    await paths.writeDurableFile(p, JSON.stringify(manifest), 0o600)
  }
}

/** Writes a managed copy inside `profileDir` and records its hash in `manifest`. */
export async function writeManagedCopy(
  dir: string,
  relPath: string,
  bytes: Buffer,
  mode: number,
  manifest: BridgeManifest
) {
  const { target, existing, isRegular } = await inspectTarget(dir, relPath)
  if (existing && !existing.isSymbolicLink() && !existing.isFile()) {
    return
  }
  const sameSize = isRegular && Number(existing?.size) === bytes.length
  const sameBytes = sameSize && (await readRegular(target))?.equals(bytes)
  const sameMode =
    process.platform === 'win32' || Boolean(existing && Number(existing.mode & 0o777n) === mode)
  if (!sameBytes || !sameMode) {
    await paths.mkdirPrivate(dirname(target))
    await paths.writeDurableFile(target, bytes, mode)
  }
  manifest[relPath] = sha256Hex(bytes)
}

/** Removes a managed copy ONLY if Orca wrote it and the user has not modified it. */
export async function removeOwnedCopyIfUnmodified(
  dir: string,
  relPath: string,
  manifest: BridgeManifest
) {
  const expectedHash = manifest[relPath]
  if (!expectedHash) {
    return
  }
  const { target, isRegular } = await inspectTarget(dir, relPath)
  const cur = isRegular ? await readRegular(target) : null
  if (cur && sha256Hex(cur) === expectedHash) {
    await fs.rm(target, { force: true })
  }
  delete manifest[relPath]
}

/** Scans an external directory once with cycle detection and strict visit/file/byte caps. */
export async function scanMirrorDirBounded(
  ctx: MirrorScanContext,
  relRoot: string,
  srcRoot: string
): Promise<ScannedMirrorDir> {
  const { realGemini, budget, platform } = ctx
  const cap = { ...DEFAULT_MIRROR_LIMITS, ...ctx.limits }
  const out: ScannedMirrorDir = {
    status: 'absent',
    files: [],
    skipped: new Set(),
    complete: true,
    warnings: []
  }
  const root = await bridge.validateExternalSource(realGemini, srcRoot, 'dir')
  if (root.status !== 'ok') {
    if (root.status !== 'absent') {
      out.status = 'error'
      out.complete = false
      out.warnings.push(root.status === 'rejected' ? root.reason : bridge.errorMessage(root.error))
    }
    return out
  }
  out.status = 'ok'
  const visited = new Set<string>()
  const noteSkip = (rel: string, status: string) => {
    if (status !== 'absent') {
      out.skipped.add(rel)
      out.complete &&= status !== 'error'
    }
  }
  const walk = async (relDir: string, srcDir: string, realDir: string, depth: number) => {
    if (budget.exhausted || depth > cap.maxDepth || budget.visitedDirs >= cap.maxDirs) {
      budget.exhausted = true
      return
    }
    const key = platform === 'win32' ? realDir.toLowerCase() : realDir
    if (visited.has(key)) {
      return
    }
    visited.add(key)
    budget.visitedDirs += 1
    const names = await fs.readdir(srcDir).catch((e: unknown) => {
      out.complete = false
      out.warnings.push(bridge.errorMessage(e))
      return null
    })
    for (const name of names ?? []) {
      if (budget.exhausted || ++budget.visitedEntries > cap.maxEntries) {
        budget.exhausted = true
        break
      }
      if (bridge.isExcludedAntigravityProfileName(name)) {
        continue
      }
      const [childRel, childSrc] = [`${relDir}/${name}`, join(srcDir, name)]
      const check = await bridge.validateExternalSource(realGemini, childSrc, 'any')
      if (check.status !== 'ok') {
        noteSkip(childRel, check.status)
        continue
      }
      if (check.kind === 'dir') {
        await walk(childRel, childSrc, check.realPath, depth + 1)
      } else if (check.info.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
        out.skipped.add(childRel)
      } else if (budget.files >= cap.maxFiles || budget.bytes + check.info.size > cap.maxBytes) {
        budget.exhausted = true
        break
      } else {
        const read = await bridge.readBoundedRegularOutcome(check.realPath)
        if (read.status === 'ok') {
          budget.files += 1
          budget.bytes += read.bytes.length
          out.files.push({ relPath: childRel, bytes: read.bytes })
        } else {
          noteSkip(childRel, read.status)
        }
      }
    }
  }
  await walk(relRoot, srcRoot, root.realPath, 0)
  out.complete &&= !budget.exhausted
  return out
}

/** Applies a scanned mirror into `profileDir`, preserving private files and untouched entries on errors/exhaustion. */
export async function applyScannedMirrorDir(
  dir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: BridgeManifest
) {
  if (scanned.status === 'error') {
    return
  }
  const seen = new Set(scanned.files.map((f) => f.relPath))
  for (const { relPath, bytes } of scanned.files) {
    await writeManagedCopy(dir, relPath, bytes, 0o600, manifest)
  }
  if (scanned.status === 'absent' || scanned.complete) {
    for (const rel of Object.keys(manifest)) {
      if (rel.startsWith(`${relRoot}/`) && !seen.has(rel) && !scanned.skipped.has(rel)) {
        await removeOwnedCopyIfUnmodified(dir, rel, manifest)
      }
    }
  }
}
