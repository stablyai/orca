import { constants, type BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import {
  hasExcludedCredentialInode,
  validateExternalSource,
  type ExternalGeminiRoot,
  type ValidatedExternalSource
} from './antigravity-profile-bridge-guard'
import * as paths from './antigravity-profile-paths'

export * from './antigravity-profile-bridge-guard'

export type ExternalObjectIdentity = { dev: bigint; ino: bigint }
export type BoundedReadOutcome =
  | { status: 'absent' }
  | { status: 'rejected'; reason: string }
  | { status: 'error'; error: unknown; bytesConsumed: number }
  | { status: 'oversize'; bytesConsumed: number }
  | { status: 'inconsistent'; bytesConsumed: number; reason: string }
  | { status: 'ok'; realPath: string; dev: bigint; ino: bigint; bytes: Buffer }
export type LinkSyncOutcome =
  | { status: 'linked'; realPath: string }
  | { status: 'preserved'; reason?: string }
  | { status: 'absent'; detached: boolean }
  | { status: 'rejected'; reason: string; detached: boolean }
  | { status: 'error'; error: unknown }
export type HistoryLinkOptions = {
  expectedRealPath?: string
  expectedIdentity?: ExternalObjectIdentity
  ownedByBridge?: boolean
}
export type EnsurePosixFileLinkInput = HistoryLinkOptions & {
  profileDir: string
  targetPath: string
  sourcePath: string
  geminiRoot: ExternalGeminiRoot
  platform: NodeJS.Platform
}
export type HistoryLinkContext = {
  dir: string
  realProfile: string
  platform: NodeJS.Platform
  geminiRoot: ExternalGeminiRoot
}

const readLink = async (link: string) => resolve(dirname(link), await fs.readlink(link))
const normLink = (p: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? p.replace(/^\\\\\?\\|[\\/]+$/g, '').toLowerCase() : resolve(p)
const isSameLink = (a: string, b: string, platform: NodeJS.Platform) =>
  normLink(a, platform) === normLink(b, platform)
const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
const isNonEmptyDirError = (error: unknown): boolean =>
  errorCode(error) === 'ENOTEMPTY' || errorCode(error) === 'EEXIST'
const isSizeExceeded = (error: unknown): boolean =>
  error instanceof FileTooLargeError || errorCode(error) === 'EFBIG'
const reject = (reason: string): ValidatedExternalSource => ({ status: 'rejected', reason })
const isInsideGeminiRoot = (candidate: string, root: ExternalGeminiRoot): boolean =>
  root.status === 'ok' &&
  (isDescendantOrEqualExact(resolve(candidate), root.realPath) ||
    isDescendantOrEqualExact(resolve(candidate), root.userPath))
const isStableRead = (before: BigIntStats, after: BigIntStats, readLen: number): boolean =>
  BigInt(readLen) === before.size &&
  after.size === before.size &&
  after.mtimeNs === before.mtimeNs &&
  after.dev === before.dev &&
  after.ino === before.ino

type LiveValidated = Extract<ValidatedExternalSource, { status: 'ok' }>
type SyncLinkInput = EnsurePosixFileLinkInput & { kind: 'file' | 'dir'; realProfile?: string }
const matchesIdentity = (
  info: Pick<BigIntStats, 'dev' | 'ino'>,
  expected?: ExternalObjectIdentity
): boolean => !expected || (info.dev === expected.dev && info.ino === expected.ino)

async function isOwnedBridgeLink(input: SyncLinkInput, rawDest: string | null): Promise<boolean> {
  if (input.ownedByBridge === true || rawDest === null) {
    return input.ownedByBridge === true
  }
  const { targetPath, sourcePath, geminiRoot, platform, expectedRealPath } = input
  if (
    isSameLink(rawDest, resolve(sourcePath), platform) ||
    (expectedRealPath !== undefined && isSameLink(rawDest, expectedRealPath, platform)) ||
    isInsideGeminiRoot(rawDest, geminiRoot)
  ) {
    return true
  }
  const resolved = await fs.realpath(targetPath).catch(() => null)
  return resolved !== null && isInsideGeminiRoot(resolved, geminiRoot)
}

async function matchesLiveLink(
  link: string,
  dest: string,
  expected: LiveValidated,
  plat: NodeJS.Platform,
  raw?: string | null
): Promise<boolean> {
  const r = raw ?? (await readLink(link).catch(() => null))
  if (
    r === null ||
    (!isSameLink(r, resolve(dest), plat) && !isSameLink(r, expected.realPath, plat))
  ) {
    return false
  }
  const [real, stat] = await Promise.all([
    fs.realpath(link).catch(() => null),
    fs.stat(link, { bigint: true }).catch(() => null)
  ])
  return (
    real !== null &&
    stat !== null &&
    isSameLink(real, expected.realPath, plat) &&
    (expected.kind === 'dir' ? stat.isDirectory() : stat.isFile()) &&
    matchesIdentity(stat, expected.info)
  )
}

export const linkPointsTo = (link: string, expectedDest: string, platform: NodeJS.Platform) =>
  readLink(link).then(
    (raw) => isSameLink(raw, resolve(expectedDest), platform),
    () => false
  )

/** Reads a regular file without following symlinks, verifying credential inode isolation and read stability. */
export async function readBoundedRegularOutcome(
  realPath: string,
  limit = ANTIGRAVITY_SETTINGS_MAX_BYTES,
  geminiRoot?: ExternalGeminiRoot
): Promise<BoundedReadOutcome> {
  let handle: fs.FileHandle | null = null
  let consumedOnError = 0
  try {
    const pre = await fs.lstat(realPath)
    if (pre.isSymbolicLink() || !pre.isFile()) {
      return { status: 'rejected', reason: `Not a regular file: ${realPath}` }
    }
    handle = await fs.open(realPath, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
    const before = await handle.stat({ bigint: true })
    if (!before.isFile()) {
      return { status: 'rejected', reason: `Not a regular file: ${realPath}` }
    }
    if (geminiRoot?.status === 'ok' && hasExcludedCredentialInode(geminiRoot, before)) {
      return { status: 'rejected', reason: `Excluded credential inode: ${realPath}` }
    }
    if (before.size > BigInt(limit)) {
      return { status: 'oversize', bytesConsumed: 0 }
    }
    consumedOnError = limit + 1
    const bytes = await readLocalFileBounded(handle, limit, Number(before.size))
    consumedOnError = bytes.length
    if (!isStableRead(before, await handle.stat({ bigint: true }), bytes.length)) {
      return {
        status: 'inconsistent',
        bytesConsumed: bytes.length,
        reason: `File changed during read: ${realPath}`
      }
    }
    return { status: 'ok', realPath, dev: before.dev, ino: before.ino, bytes }
  } catch (error) {
    if (isSizeExceeded(error)) {
      return { status: 'oversize', bytesConsumed: consumedOnError }
    }
    return isDefinitiveAbsence(error)
      ? { status: 'absent' }
      : { status: 'error', error, bytesConsumed: consumedOnError }
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export const readExternalSourceFile = async (
  geminiRoot: ExternalGeminiRoot,
  sourcePath: string,
  limit = ANTIGRAVITY_SETTINGS_MAX_BYTES
): Promise<BoundedReadOutcome> => {
  const checked = await validateExternalSource(geminiRoot, sourcePath, 'file')
  if (checked.status === 'ok') {
    return readBoundedRegularOutcome(checked.realPath, limit, geminiRoot)
  }
  return checked.status === 'error' ? { ...checked, bytesConsumed: 0 } : checked
}

async function syncExternalLink(input: SyncLinkInput): Promise<LinkSyncOutcome> {
  const { profileDir, targetPath, sourcePath, geminiRoot, platform, kind, realProfile } = input
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(targetPath))
  const live = await validateExternalSource(geminiRoot, sourcePath, kind)
  if (live.status === 'error') {
    return live
  }
  const effective =
    live.status !== 'ok'
      ? live
      : (input.expectedRealPath && !isSameLink(live.realPath, input.expectedRealPath, platform)) ||
          !matchesIdentity(live.info, input.expectedIdentity)
        ? reject(`Source changed since scan: ${sourcePath}`)
        : realProfile && isDescendantOrEqualExact(live.realPath, realProfile)
          ? reject(`Targets profile directory: ${sourcePath}`)
          : live
  const existing = await lstatIfPresent(targetPath)
  const isLink = Boolean(existing?.isSymbolicLink())
  const rawDest = isLink ? await readLink(targetPath).catch(() => null) : null
  const removeLink = kind === 'dir' ? removeDirectoryLink : (p: string) => fs.unlink(p)
  if (effective.status !== 'ok') {
    const detached = isLink && (await isOwnedBridgeLink(input, rawDest))
    if (detached) {
      await removeLink(targetPath)
    }
    return effective.status === 'rejected'
      ? { status: 'rejected', reason: effective.reason, detached }
      : { status: 'absent', detached }
  }
  if (isLink) {
    if (await matchesLiveLink(targetPath, sourcePath, effective, platform, rawDest)) {
      return { status: 'linked', realPath: effective.realPath }
    }
    if (!(await isOwnedBridgeLink(input, rawDest))) {
      return { status: 'preserved', reason: `Preserved unowned symlink: ${targetPath}` }
    }
    await removeLink(targetPath)
    if (rawDest !== null && isSameLink(rawDest, resolve(sourcePath), platform)) {
      return { status: 'rejected', reason: `Link target changed: ${sourcePath}`, detached: true }
    }
  } else if (existing) {
    const emptyDirRemoved =
      kind === 'dir' &&
      existing.isDirectory() &&
      (await fs.rmdir(targetPath).then(
        () => true,
        (e: unknown) =>
          isNonEmptyDirError(e) ? false : isDefinitiveAbsence(e) ? true : Promise.reject(e)
      ))
    if (!emptyDirRemoved) {
      return { status: 'preserved' }
    }
  }
  await paths.mkdirPrivate(dirname(targetPath))
  const linkType = kind === 'file' ? 'file' : platform === 'win32' ? 'junction' : 'dir'
  await fs.symlink(sourcePath, targetPath, linkType)
  if (!(await matchesLiveLink(targetPath, sourcePath, effective, platform))) {
    await removeLink(targetPath).catch(() => undefined)
    return { status: 'rejected', reason: `Link target changed: ${sourcePath}`, detached: true }
  }
  return { status: 'linked', realPath: effective.realPath }
}

/** Revalidates live source before creating or reusing a POSIX file symlink; preserves unowned links. */
export const ensurePosixFileLink = (input: EnsurePosixFileLinkInput): Promise<LinkSyncOutcome> =>
  syncExternalLink({ ...input, kind: 'file' })

/** Revalidates live history dir before linking; preserves unowned links and nonempty dirs. */
export const ensureHistoryDirLink = (
  ctx: HistoryLinkContext,
  link: string,
  dest: string,
  expected?: string | HistoryLinkOptions
): Promise<LinkSyncOutcome> =>
  syncExternalLink({
    profileDir: ctx.dir,
    realProfile: ctx.realProfile,
    targetPath: link,
    sourcePath: dest,
    geminiRoot: ctx.geminiRoot,
    platform: ctx.platform,
    kind: 'dir',
    ...(typeof expected === 'string' ? { expectedRealPath: expected } : expected)
  })
