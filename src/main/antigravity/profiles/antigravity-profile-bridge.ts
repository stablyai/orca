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
const EXCLUDED = new Set([
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  'cache',
  '.cli-server.json',
  'lock',
  BRIDGE_MANIFEST_FILE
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
  platform === 'win32' ? p.replace(/^\\\\\?\\|[\\/]+$/g, '').toLowerCase() : resolve(p)
const isSameLink = (a: string, b: string, platform: NodeJS.Platform) =>
  normLink(a, platform) === normLink(b, platform)
const isNonEmptyDirError = (error: unknown): boolean =>
  ['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')
const reject = (reason: string): ValidatedExternalSource => ({ status: 'rejected', reason })

async function matchesLiveLink(
  link: string,
  [dest, realExpected]: [string, string],
  plat: NodeJS.Platform,
  raw?: string | null
) {
  const [r, real] = [raw ?? (await readLink(link)), await fs.realpath(link).catch(() => null)]
  return (
    real !== null &&
    isSameLink(real, realExpected, plat) &&
    (isSameLink(r, resolve(dest), plat) || isSameLink(r, realExpected, plat))
  )
}

type MissingOrError = { status: 'absent' } | { status: 'error'; error: unknown }
type SourceIssue = MissingOrError | { status: 'rejected'; reason: string }
export type ExternalGeminiRoot = MissingOrError | { status: 'ok'; realPath: string }
export type ValidatedExternalSource =
  | SourceIssue
  | { status: 'ok'; kind: 'file' | 'dir'; realPath: string; info: Stats }
export type BoundedReadOutcome =
  | SourceIssue
  | { status: 'oversize' }
  | { status: 'ok'; realPath: string; bytes: Buffer }
export type HistoryLinkContext = { dir: string; realProfile: string; platform: NodeJS.Platform }

export const resolveExternalGeminiRoot = (userGemini: string): Promise<ExternalGeminiRoot> =>
  fs.realpath(userGemini).then(
    (realPath) => ({ status: 'ok', realPath }),
    (error: unknown) =>
      isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
  )
export const linkPointsTo = (link: string, expectedDest: string, platform: NodeJS.Platform) =>
  readLink(link).then(
    (raw) => isSameLink(raw, resolve(expectedDest), platform),
    () => false
  )

/** Resolves an external `~/.gemini` source and rejects escapes, excluded aliases, and app-data root links. */
export async function validateExternalSource(
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string,
  expectedKind: 'file' | 'dir' | 'any'
): Promise<ValidatedExternalSource> {
  if (geminiRoot.status !== 'ok') {
    return geminiRoot
  }
  try {
    const realSource = await fs.realpath(sourcePath).catch(nullIfAbsent)
    if (!realSource) {
      return { status: 'absent' }
    }
    const rel = relative(geminiRoot.realPath, realSource)
    if (!rel || !isDescendantOrEqualExact(realSource, geminiRoot.realPath)) {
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
    if (kind === 'dir' && realSource === join(geminiRoot.realPath, APP)) {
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
    return error instanceof FileTooLargeError
      ? { status: 'oversize' }
      : isDefinitiveAbsence(error)
        ? { status: 'absent' }
        : { status: 'error', error }
  }
}

export const readValidatedExternalFile = async (
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string
): Promise<BoundedReadOutcome> => {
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
  if (validated.status !== 'ok') {
    if (isLink && rawDest !== null && isSameLink(rawDest, resolve(source), platform)) {
      await fs.unlink(target)
    }
    return false
  }
  if (existing && !isLink) {
    return false
  }
  if (isLink) {
    if (await matchesLiveLink(target, [source, validated.realPath], platform, rawDest)) {
      return true
    }
    await fs.unlink(target)
  }
  await paths.mkdirPrivate(dirname(target))
  await fs.symlink(source, target, 'file')
  return true
}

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
  if (validated.status !== 'ok' || isDescendantOrEqualExact(validated.realPath, ctx.realProfile)) {
    if (existing?.isSymbolicLink()) {
      await removeDirectoryLink(link)
    }
    return
  }
  if (existing?.isSymbolicLink()) {
    if (await matchesLiveLink(link, [dest, validated.realPath], ctx.platform)) {
      return
    }
    await removeDirectoryLink(link)
  } else if (existing) {
    if (!existing.isDirectory()) {
      return
    }
    const ok = await fs.rmdir(link).then(
      () => true,
      (e: unknown) =>
        isNonEmptyDirError(e) ? false : isDefinitiveAbsence(e) ? true : Promise.reject(e)
    )
    if (!ok) {
      return
    }
  }
  await paths.mkdirPrivate(dirname(link))
  await fs.symlink(dest, link, ctx.platform === 'win32' ? 'junction' : 'dir')
}
