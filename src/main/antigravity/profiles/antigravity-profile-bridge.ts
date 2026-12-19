import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { FileTooLargeError } from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as slots from '../native-credential-slot'
import * as paths from './antigravity-profile-paths'

const APP = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
export const BRIDGE_MANIFEST_FILE = '.orca-bridge-manifest.json'
const STATIC_EXCLUDED = ['cache', '.cli-server.json', 'lock', BRIDGE_MANIFEST_FILE]
const EXCLUDED = new Set([
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  ...STATIC_EXCLUDED
])
const EXCLUDED_SUFFIX =
  /(?:\.lock(?:\.[^./\\]+)?|\.lck|\.sqlite3?(?:-wal|-shm)?|\.db(?:-wal|-shm)?)$/i

/** Hard exclusion guard: credentials, cache, server state, locks, and SQLite stay isolated. */
export const isExcludedAntigravityProfileName = (name: string): boolean =>
  EXCLUDED.has(name.toLowerCase()) ||
  EXCLUDED_SUFFIX.test(name) ||
  slots.isAgyLoginTempFileName(name)
export const joinRel = (base: string, relPath: string): string => join(base, ...relPath.split('/'))
export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const nullIfAbsent = (error: unknown): null => {
  if (isDefinitiveAbsence(error)) {
    return null
  }
  throw error
}
const readLink = async (link: string) => resolve(dirname(link), await fs.readlink(link))
const normLink = (p: string, platform: NodeJS.Platform) =>
  platform === 'win32'
    ? p
        .replace(/^\\\\\?\\/, '')
        .replace(/[\\/]+$/, '')
        .toLowerCase()
    : resolve(p)
const isSameLink = (a: string, b: string, platform: NodeJS.Platform) =>
  normLink(a, platform) === normLink(b, platform)
const isNonEmptyDirError = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOTEMPTY' || code === 'EEXIST'
}
const reject = (reason: string): ValidatedExternalSource => ({ status: 'rejected', reason })

export type ExternalGeminiRoot =
  | { status: 'ok'; realPath: string }
  | { status: 'absent' }
  | { status: 'error'; error: unknown }

type SourceIssue =
  | { status: 'absent' }
  | { status: 'rejected'; reason: string }
  | { status: 'error'; error: unknown }
export type ValidatedExternalSource =
  | SourceIssue
  | { status: 'ok'; kind: 'file' | 'dir'; realPath: string; info: Stats }
export type BoundedReadOutcome =
  | SourceIssue
  | { status: 'oversize' }
  | { status: 'ok'; realPath: string; bytes: Buffer }

export async function resolveExternalGeminiRoot(userGemini: string): Promise<ExternalGeminiRoot> {
  try {
    return { status: 'ok', realPath: await fs.realpath(userGemini) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
  }
}

export async function linkPointsTo(
  link: string,
  expectedDest: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    return isSameLink(await readLink(link), resolve(expectedDest), platform)
  } catch {
    return false
  }
}

/** Resolves an external `~/.gemini` source and rejects escapes, excluded aliases, and app-data root links. */
export async function validateExternalSource(
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string,
  expectedKind: 'file' | 'dir' | 'any'
): Promise<ValidatedExternalSource> {
  if (geminiRoot.status !== 'ok') {
    return geminiRoot
  }
  const realGemini = geminiRoot.realPath
  try {
    const realSource = await fs.realpath(sourcePath).catch(nullIfAbsent)
    if (!realSource) {
      return { status: 'absent' }
    }
    const rel = relative(realGemini, realSource)
    if (!rel || !isDescendantOrEqualExact(realSource, realGemini)) {
      return reject(`Escapes ~/.gemini: ${sourcePath}`)
    }
    if (rel.split(sep).some(isExcludedAntigravityProfileName)) {
      return reject(`Excluded path alias: ${sourcePath}`)
    }
    const info = await fs.stat(realSource).catch(nullIfAbsent)
    const kind = info?.isDirectory() ? 'dir' : info?.isFile() ? 'file' : null
    if (!info || !kind || (expectedKind !== 'any' && kind !== expectedKind)) {
      return { status: 'absent' }
    }
    if (kind === 'dir' && realSource === join(realGemini, APP)) {
      return reject(`Targets app data root: ${sourcePath}`)
    }
    return { status: 'ok', kind, realPath: realSource, info }
  } catch (error) {
    return { status: 'error', error }
  }
}

export async function readBoundedRegularOutcome(
  realPath: string,
  limit = ANTIGRAVITY_SETTINGS_MAX_BYTES
): Promise<BoundedReadOutcome> {
  try {
    const bytes = await paths.readRegularNoFollowBounded(realPath, limit)
    return { status: 'ok', realPath, bytes }
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return { status: 'oversize' }
    }
    return isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
  }
}

export async function readValidatedExternalFile(
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string
): Promise<BoundedReadOutcome> {
  const checked = await validateExternalSource(geminiRoot, sourcePath, 'file')
  return checked.status === 'ok' ? readBoundedRegularOutcome(checked.realPath) : checked
}

/** Syncs a validated POSIX file symlink; preserves real private files and detaches stale/unsafe links. */
export async function syncValidatedPosixFileLink(
  dir: string,
  target: string,
  source: string,
  validated: ValidatedExternalSource,
  platform: NodeJS.Platform
): Promise<boolean> {
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  if (validated.status === 'error') {
    return false
  }
  const existing = await lstatIfPresent(target)
  const isLink = Boolean(existing?.isSymbolicLink())
  const rawDest = isLink ? await readLink(target) : null
  const sameSource = rawDest !== null && isSameLink(rawDest, resolve(source), platform)
  if (validated.status !== 'ok') {
    if (isLink && sameSource) {
      await fs.unlink(target)
    }
    return false
  }
  if (existing && !isLink) {
    return false
  }
  if (isLink) {
    const realDest = await fs.realpath(target).catch(() => null)
    if (
      (sameSource || (rawDest !== null && isSameLink(rawDest, validated.realPath, platform))) &&
      realDest !== null &&
      isSameLink(realDest, validated.realPath, platform)
    ) {
      return true
    }
    await fs.unlink(target)
  }
  await paths.mkdirPrivate(dirname(target))
  await fs.symlink(source, target, 'file')
  return true
}

export type HistoryLinkContext = { dir: string; realProfile: string; platform: NodeJS.Platform }

/** Strictly link-only history bridge: detaches unsafe/stale links without touching targets, preserves real private history. */
export async function linkExistingHistoryDir(
  ctx: HistoryLinkContext,
  link: string,
  dest: string,
  validated: ValidatedExternalSource
) {
  await paths.assertContainedNonSymlinkPath(ctx.dir, dirname(link))
  if (validated.status === 'error') {
    return
  }
  const existing = await lstatIfPresent(link)
  const unsafeOrAbsent =
    validated.status !== 'ok' || isDescendantOrEqualExact(validated.realPath, ctx.realProfile)
  if (unsafeOrAbsent) {
    if (existing?.isSymbolicLink()) {
      await removeDirectoryLink(link)
    }
    return
  }
  if (existing?.isSymbolicLink()) {
    const rawDest = await readLink(link)
    const realDest = await fs.realpath(link).catch(() => null)
    const matchesDest =
      isSameLink(rawDest, resolve(dest), ctx.platform) ||
      isSameLink(rawDest, validated.realPath, ctx.platform)
    if (
      matchesDest &&
      realDest !== null &&
      isSameLink(realDest, validated.realPath, ctx.platform)
    ) {
      return
    }
    await removeDirectoryLink(link)
  } else if (existing) {
    if (!existing.isDirectory()) {
      return
    }
    try {
      await fs.rmdir(link)
    } catch (error) {
      if (isNonEmptyDirError(error)) {
        return
      }
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  await paths.mkdirPrivate(dirname(link))
  await fs.symlink(dest, link, ctx.platform === 'win32' ? 'junction' : 'dir')
}
