import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { FileTooLargeError } from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { linkAntigravityFolder } from '../antigravity-chat-user-skills'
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
const reject = (reason: string): ValidatedExternalSource => ({ status: 'rejected', reason })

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

/** Resolves an external `~/.gemini` source and rejects escapes, excluded aliases, and app-data root links. */
export async function validateExternalSource(
  realGemini: string | null,
  sourcePath: string,
  expectedKind: 'file' | 'dir' | 'any'
): Promise<ValidatedExternalSource> {
  if (!realGemini) {
    return { status: 'absent' }
  }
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

export async function readBoundedRegularOutcome(realPath: string): Promise<BoundedReadOutcome> {
  try {
    const bytes = await paths.readRegularNoFollowBounded(realPath, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    return { status: 'ok', realPath, bytes }
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return { status: 'oversize' }
    }
    return isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
  }
}

export async function readValidatedExternalFile(
  realGemini: string | null,
  sourcePath: string
): Promise<BoundedReadOutcome> {
  const checked = await validateExternalSource(realGemini, sourcePath, 'file')
  return checked.status === 'ok' ? readBoundedRegularOutcome(checked.realPath) : checked
}

/** Syncs a validated POSIX dir or file symlink; removes only stale symlinks on absence/rejection. */
export async function syncValidatedPosixLink(
  dir: string,
  target: string,
  source: string,
  validated: ValidatedExternalSource,
  kind: 'file' | 'dir',
  platform: NodeJS.Platform
) {
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  if (kind === 'dir' && validated.status === 'ok') {
    await linkAntigravityFolder(target, source, platform)
    return
  }
  const existing = await lstatIfPresent(target)
  const isLink = Boolean(existing?.isSymbolicLink())
  const same = isLink && (await readLink(target)) === resolve(source)
  if (validated.status !== 'ok') {
    const stale = validated.status === 'absent' || validated.status === 'rejected'
    if (stale && (kind === 'dir' ? isLink : same)) {
      await fs.unlink(target)
    }
    return
  }
  if (same || (existing && !isLink && !existing.isFile())) {
    return
  }
  if (existing) {
    await fs.unlink(target)
  }
  await paths.mkdirPrivate(dirname(target))
  await fs.symlink(source, target, 'file')
}

export type HistoryLinkContext = { dir: string; realProfile: string; platform: NodeJS.Platform }

/** Strictly link-only history bridge: never writes externally and preserves nonempty private history. */
export async function linkExistingHistoryDir(
  ctx: HistoryLinkContext,
  link: string,
  dest: string,
  validated: ValidatedExternalSource
) {
  if (validated.status !== 'ok' || isDescendantOrEqualExact(validated.realPath, ctx.realProfile)) {
    return
  }
  await paths.assertContainedNonSymlinkPath(ctx.dir, dirname(link))
  const existing = await lstatIfPresent(link)
  if (existing?.isSymbolicLink()) {
    const target = await readLink(link)
    if (
      target === resolve(dest) ||
      target === validated.realPath ||
      (await fs.stat(link).catch(() => null))
    ) {
      return
    }
    await fs.unlink(link)
  } else if (existing) {
    if (!existing.isDirectory() || (await fs.readdir(link)).length > 0) {
      return
    }
    await fs.rmdir(link)
  }
  await paths.mkdirPrivate(dirname(link))
  await fs.symlink(dest, link, ctx.platform === 'win32' ? 'junction' : 'dir')
}
