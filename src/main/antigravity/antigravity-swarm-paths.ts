// Safe conversation ID validation (flat UUIDs + nested v1/ IDs), async realpath containment
// under brain/, and cross-platform screenshot frame path validation.

import { realpath, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { AntigravitySwarmFrameMimeType } from '../../shared/antigravity-swarm/antigravity-swarm-types'

export {
  locateSwarmInBrainDirs,
  resolveSessionSwarmBrainDirs,
  resolveTerminalSwarmBrainDirs,
  type LocatedSwarm
} from './antigravity-swarm-locator'

export const SWARM_MAX_FRAME_BYTES = 8 * 1024 * 1024

export const FLAT_CONVERSATION_ID_RE = /^[0-9a-f-]{8,}$/i
export const V1_REALM_RE = /^[A-Za-z0-9_-]{1,64}$/
export const V1_ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/
export const V1_LEAF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/

const FRAME_MIME_BY_EXT: Readonly<Record<string, AntigravitySwarmFrameMimeType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export function isQualifiedSwarmConversationId(id: string): boolean {
  if (
    typeof id !== 'string' ||
    !id.startsWith('v1/') ||
    id.includes('..') ||
    id.includes('%') ||
    id.includes('\0') ||
    id.includes('\\')
  ) {
    return false
  }
  const parts = id.split('/')
  return (
    parts.length === 4 &&
    V1_REALM_RE.test(parts[1]) &&
    V1_ACTOR_RE.test(parts[2]) &&
    V1_LEAF_RE.test(parts[3])
  )
}

export function isValidSwarmConversationId(id: string): boolean {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.includes('..') ||
    id.includes('%') ||
    id.includes('\0') ||
    id.includes('\\')
  ) {
    return false
  }
  return FLAT_CONVERSATION_ID_RE.test(id) || isQualifiedSwarmConversationId(id)
}

function normalizeForPrefixComparison(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

function dirPrefix(dirPath: string): string {
  const normalized = normalizeForPrefixComparison(dirPath)
  return normalized.endsWith(sep) ? normalized : `${normalized}${sep}`
}

export function isInsideRealDir(realParentDir: string, realTargetPath: string): boolean {
  return normalizeForPrefixComparison(realTargetPath).startsWith(dirPrefix(realParentDir))
}

export async function resolveRealBrainDir(brainDir: string): Promise<string | null> {
  try {
    const real = await realpath(brainDir)
    return (await stat(real)).isDirectory() ? real : null
  } catch {
    return null
  }
}

/** Resolves a subpath inside `<brainDir>/<convId>/...` with lexical prefix enforcement. */
export function resolveBrainSubpath(
  brainDir: string,
  convId: string,
  ...rel: string[]
): string | null {
  if (!brainDir || !isValidSwarmConversationId(convId)) {
    return null
  }
  const root = resolve(brainDir)
  const sub = resolve(root, ...convId.split('/'))
  if (!isInsideRealDir(root, sub)) {
    return null
  }
  const full = rel.length > 0 ? resolve(sub, ...rel) : sub
  return full === sub || isInsideRealDir(sub, full) ? full : null
}

/** Verifies `targetPath` exists and its `realpath` resides inside `realpath(brainDir)`. */
export async function isPathWithinRealBrain(
  brainDir: string,
  targetPath: string,
  requireRegularFile = false
): Promise<boolean> {
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain || !targetPath) {
    return false
  }
  try {
    const realTarget = await realpath(targetPath)
    if (!isInsideRealDir(realBrain, realTarget)) {
      return false
    }
    return requireRegularFile ? (await stat(realTarget)).isFile() : true
  } catch {
    return false
  }
}

/** Cross-platform path syntax guard: allows Windows drive paths on win32, rejects %, NUL, UNC, and dot segments. */
export function isSafeSwarmTargetPathSyntax(
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!targetPath || targetPath.length > 4096 || /[%\0]/.test(targetPath)) {
    return false
  }
  if (platform === 'win32') {
    if (!WINDOWS_DRIVE_ABS_RE.test(targetPath)) {
      return false
    }
  } else if (!targetPath.startsWith('/') || targetPath.includes('\\')) {
    return false
  }
  return !targetPath.split(/[\\/]/).some((seg) => seg === '.' || seg === '..')
}

/** Canonicalizes a `file` action target: safe characters, regular file inside `realpath(brainDir)`. */
export async function resolveCanonicalFileInBrain(
  brainDir: string,
  targetPath: string
): Promise<string | null> {
  if (!isSafeSwarmTargetPathSyntax(targetPath)) {
    return null
  }
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain) {
    return null
  }
  try {
    const realTarget = await realpath(targetPath)
    if (!isInsideRealDir(realBrain, realTarget)) {
      return null
    }
    return (await stat(realTarget)).isFile() ? realTarget : null
  } catch {
    return null
  }
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

export function frameMimeTypeForPath(framePath: string): AntigravitySwarmFrameMimeType | undefined {
  const extMatch = /\.[a-z]+$/i.exec(framePath)
  const ext = extMatch ? extMatch[0].toLowerCase() : ''
  return Object.hasOwn(FRAME_MIME_BY_EXT, ext) ? FRAME_MIME_BY_EXT[ext] : undefined
}

export type ValidatedSwarmFrame =
  | { ok: true; realPath: string; mimeType: AntigravitySwarmFrameMimeType; size: number }
  | { ok: false; error: 'not_found' | 'forbidden' | 'too_large' }

/**
 * Validates a frame screenshot request: must be explicitly listed in current `view.json.reel.frames`
 * or worker `Screenshot:` posts, have an image extension, pass cross-platform syntax checks, resolve
 * via `realpath` to a regular file under `realpath(brainDir)`, and be <= 8 MiB.
 */
export async function validateSwarmFramePath(
  brainDir: string,
  framePath: string,
  listedPaths: ReadonlySet<string>
): Promise<ValidatedSwarmFrame> {
  if (!isSafeSwarmTargetPathSyntax(framePath) || !listedPaths.has(framePath)) {
    return { ok: false, error: 'forbidden' }
  }
  const mimeType = frameMimeTypeForPath(framePath)
  if (!mimeType) {
    return { ok: false, error: 'forbidden' }
  }
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain) {
    return { ok: false, error: 'not_found' }
  }
  let realTarget: string
  try {
    realTarget = await realpath(framePath)
  } catch (error) {
    return { ok: false, error: isEnoent(error) ? 'not_found' : 'forbidden' }
  }
  if (!isInsideRealDir(realBrain, realTarget)) {
    return { ok: false, error: 'forbidden' }
  }
  let st
  try {
    st = await stat(realTarget)
  } catch (error) {
    return { ok: false, error: isEnoent(error) ? 'not_found' : 'forbidden' }
  }
  if (!st.isFile()) {
    return { ok: false, error: 'forbidden' }
  }
  if (st.size > SWARM_MAX_FRAME_BYTES) {
    return { ok: false, error: 'too_large' }
  }
  return { ok: true, realPath: realTarget, mimeType, size: st.size }
}
