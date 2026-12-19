import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import * as slots from '../native-credential-slot'
import * as paths from './antigravity-profile-paths'

const APP = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
const STAGE_DIR = '.orca-credential-switch'
const MAX_CREDENTIAL_ENTRIES = 256
const KNOWN_CREDENTIAL_FILES = [
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  `${slots.ANTIGRAVITY_LEGACY_TOKEN_FILE}.v2`
]
export const BRIDGE_MANIFEST_FILE = '.orca-bridge-manifest.json'
const EXCLUDED = new Set([
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  STAGE_DIR,
  'cache',
  '.cli-server.json',
  'lock',
  BRIDGE_MANIFEST_FILE
])
const EXCLUDED_SUFFIX =
  /(?:\.lock(?:\.[^./\\]+)?|\.lck|\.sqlite[^/\\]*|\.db(?:-(?:wal|shm|journal))?)$/i
const INVALID_REL_SEG_RE = /^(?:\.\.?$|[a-zA-Z]:)/
const isCredentialSegment = (lower: string): boolean =>
  lower.includes('antigravity-oauth-token') || lower.includes('antigravity-unified-session')

/** Hard exclusion guard: credentials, recovery stages, cache, server state, locks, and SQLite stay isolated. */
export const isExcludedAntigravityProfileName = (name: string): boolean => {
  const lower = name.toLowerCase()
  return (
    EXCLUDED.has(lower) ||
    isCredentialSegment(lower) ||
    EXCLUDED_SUFFIX.test(name) ||
    slots.isAgyLoginTempFileName(name)
  )
}
export const isExcludedExternalPath = (relPath: string): boolean =>
  relPath.split(/[\\/]+/).some((seg) => Boolean(seg) && isExcludedAntigravityProfileName(seg))
export const isUnsafeRelativePath = (relPath: string): boolean =>
  !relPath ||
  /[\0\\]/.test(relPath) ||
  relPath
    .split('/')
    .some((seg) => !seg || INVALID_REL_SEG_RE.test(seg) || isExcludedAntigravityProfileName(seg))
export const joinRel = (base: string, relPath: string): string => join(base, ...relPath.split('/'))
export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const nullIfAbsent = (error: unknown): null => {
  if (isDefinitiveAbsence(error)) {
    return null
  }
  throw error
}
const reject = (reason: string): ValidatedExternalSource => ({ status: 'rejected', reason })
const inodeKey = (info: Pick<BigIntStats, 'dev' | 'ino'>): string | null =>
  info.dev !== 0n || info.ino !== 0n ? `${info.dev}:${info.ino}` : null

type MissingOrError = { status: 'absent' } | { status: 'error'; error: unknown }
export type ExternalSourceIssue = MissingOrError | { status: 'rejected'; reason: string }
type OkGeminiRoot = {
  status: 'ok'
  realPath: string
  userPath: string
  excludedInodes: ReadonlySet<string>
}
export type ExternalGeminiRoot = MissingOrError | OkGeminiRoot
export type ValidatedExternalSource =
  | ExternalSourceIssue
  | { status: 'ok'; kind: 'file' | 'dir'; realPath: string; info: BigIntStats }

async function recordInode(filePath: string, out: Set<string>) {
  const info = await fs.lstat(filePath, { bigint: true }).catch(() => null)
  const key = info?.isFile() ? inodeKey(info) : null
  if (key) {
    out.add(key)
  }
}

async function scanCredentialDir(dirPath: string, out: Set<string>, matchAll: boolean) {
  const dirInfo = await fs.lstat(dirPath).catch(() => null)
  if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    return
  }
  const handle = await fs.opendir(dirPath, { bufferSize: 32 }).catch(() => null)
  if (!handle) {
    return
  }
  try {
    for (let i = 0; i < MAX_CREDENTIAL_ENTRIES; i += 1) {
      const entry = await handle.read()
      if (!entry) {
        break
      }
      if (matchAll || isCredentialSegment(entry.name.toLowerCase())) {
        await recordInode(join(dirPath, entry.name), out)
      }
    }
  } catch {
    // Best-effort collection ignores absent or unreadable credential dirs.
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Collects `(dev, ino)` identities of known external credential and recovery files. */
export async function collectExcludedCredentialInodes(
  realGeminiRoot: string
): Promise<Set<string>> {
  const out = new Set<string>()
  const appDir = join(realGeminiRoot, APP)
  const stageDir = join(appDir, STAGE_DIR)
  await recordInode(join(realGeminiRoot, slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE), out)
  for (const name of KNOWN_CREDENTIAL_FILES) {
    await recordInode(join(appDir, name), out)
  }
  await scanCredentialDir(appDir, out, false)
  await scanCredentialDir(stageDir, out, true)
  await scanCredentialDir(join(stageDir, 'archive'), out, true)
  return out
}

export async function resolveExternalGeminiRoot(userGemini: string): Promise<ExternalGeminiRoot> {
  try {
    const realPath = await fs.realpath(userGemini)
    return {
      status: 'ok',
      realPath,
      userPath: resolve(userGemini),
      excludedInodes: await collectExcludedCredentialInodes(realPath)
    }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
  }
}

function hasExcludedLogicalSegment(root: OkGeminiRoot, candidatePath: string): boolean {
  const resolved = resolve(candidatePath)
  for (const base of new Set([root.userPath, root.realPath])) {
    if (isDescendantOrEqualExact(resolved, base)) {
      const rel = relative(base, resolved)
      if (rel && isExcludedExternalPath(rel)) {
        return true
      }
    }
  }
  return false
}

export async function hasExcludedCredentialInode(
  root: OkGeminiRoot,
  info: BigIntStats
): Promise<boolean> {
  const key = inodeKey(info)
  if (!key) {
    return false
  }
  if (root.excludedInodes.has(key)) {
    return true
  }
  return info.nlink > 1n && (await collectExcludedCredentialInodes(root.realPath)).has(key)
}

/** Resolves an external `~/.gemini` source and rejects escapes, excluded aliases, broken links, and credential inodes. */
export async function validateExternalSource(
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string,
  expectedKind: 'file' | 'dir' | 'any'
): Promise<ValidatedExternalSource> {
  if (geminiRoot.status !== 'ok') {
    return geminiRoot
  }
  try {
    if (hasExcludedLogicalSegment(geminiRoot, sourcePath)) {
      return reject(`Excluded path: ${sourcePath}`)
    }
    const realSource = await fs.realpath(sourcePath).catch(nullIfAbsent)
    if (!realSource) {
      const entry = await lstatIfPresent(sourcePath)
      return entry?.isSymbolicLink()
        ? reject(`Broken symlink: ${sourcePath}`)
        : { status: 'absent' }
    }
    const rel = relative(geminiRoot.realPath, realSource)
    if (!rel || !isDescendantOrEqualExact(realSource, geminiRoot.realPath)) {
      return reject(`Escapes ~/.gemini: ${sourcePath}`)
    }
    if (isExcludedExternalPath(rel)) {
      return reject(`Excluded path alias: ${sourcePath}`)
    }
    const info = await fs.stat(realSource, { bigint: true }).catch(nullIfAbsent)
    if (!info) {
      return { status: 'absent' }
    }
    const kind = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : null
    if (!kind || (expectedKind !== 'any' && kind !== expectedKind)) {
      return reject(`Unexpected kind at ${sourcePath}`)
    }
    if (kind === 'dir' && realSource === join(geminiRoot.realPath, APP)) {
      return reject(`Targets app data root: ${sourcePath}`)
    }
    if (kind === 'file' && (await hasExcludedCredentialInode(geminiRoot, info))) {
      return reject(`Excluded credential inode: ${sourcePath}`)
    }
    return { status: 'ok', kind, realPath: realSource, info }
  } catch (error) {
    return { status: 'error', error }
  }
}

/** Validates a live external path or existing profile link target against `~/.gemini` boundaries. */
export async function validateExternalTarget(
  geminiRoot: ExternalGeminiRoot,
  targetPath: string,
  expectedKind: 'file' | 'dir' | 'any' = 'any'
): Promise<ValidatedExternalSource> {
  if (geminiRoot.status !== 'ok') {
    return geminiRoot
  }
  try {
    const entry = await lstatIfPresent(targetPath)
    if (entry?.isSymbolicLink()) {
      const immediate = resolve(dirname(targetPath), await fs.readlink(targetPath))
      if (hasExcludedLogicalSegment(geminiRoot, immediate)) {
        return reject(`Excluded link target: ${targetPath}`)
      }
    }
  } catch (error) {
    return { status: 'error', error }
  }
  return validateExternalSource(geminiRoot, targetPath, expectedKind)
}
