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
  type ExternalSourceIssue,
  type ValidatedExternalSource
} from './antigravity-profile-bridge-guard'
import * as paths from './antigravity-profile-paths'

export * from './antigravity-profile-bridge-guard'

export type BoundedReadOutcome =
  | ExternalSourceIssue
  | { status: 'oversize'; bytesConsumed: number }
  | { status: 'inconsistent'; bytesConsumed: number; reason: string }
  | { status: 'ok'; realPath: string; bytes: Buffer }
export type LinkSyncOutcome =
  | { status: 'linked'; realPath: string }
  | { status: 'preserved' }
  | { status: 'absent'; detached: boolean }
  | { status: 'rejected'; reason: string; detached: boolean }
  | { status: 'error'; error: unknown }
export type EnsurePosixFileLinkInput = {
  profileDir: string
  targetPath: string
  sourcePath: string
  geminiRoot: ExternalGeminiRoot
  platform: NodeJS.Platform
  expectedRealPath?: string
  owned?: boolean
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
const isNonEmptyDirError = (error: unknown): boolean =>
  ['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')
const isSizeExceeded = (error: unknown): boolean =>
  error instanceof FileTooLargeError || (error as NodeJS.ErrnoException | null)?.code === 'EFBIG'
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

const isManagedTargetLink = (
  rawDest: string | null,
  sourcePath: string,
  geminiRoot: ExternalGeminiRoot,
  platform: NodeJS.Platform,
  expectedRealPath?: string,
  owned?: boolean
): boolean =>
  rawDest !== null &&
  (isSameLink(rawDest, resolve(sourcePath), platform) ||
    (expectedRealPath !== undefined && isSameLink(rawDest, expectedRealPath, platform)) ||
    (owned === true && isInsideGeminiRoot(rawDest, geminiRoot)))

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
    if (geminiRoot?.status === 'ok' && (await hasExcludedCredentialInode(geminiRoot, before))) {
      return { status: 'rejected', reason: `Excluded credential inode: ${realPath}` }
    }
    if (before.size > BigInt(limit)) {
      return { status: 'oversize', bytesConsumed: 0 }
    }
    const bytes = await readLocalFileBounded(handle, limit, Number(before.size))
    if (!isStableRead(before, await handle.stat({ bigint: true }), bytes.length)) {
      return {
        status: 'inconsistent',
        bytesConsumed: bytes.length,
        reason: `File changed during read: ${realPath}`
      }
    }
    return { status: 'ok', realPath, bytes }
  } catch (error) {
    if (isSizeExceeded(error)) {
      return { status: 'oversize', bytesConsumed: limit }
    }
    return isDefinitiveAbsence(error) ? { status: 'absent' } : { status: 'error', error }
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
  return checked.status === 'ok'
    ? readBoundedRegularOutcome(checked.realPath, limit, geminiRoot)
    : checked
}

/** Revalidates live source before creating or reusing a POSIX file symlink; detaches stale/unsafe managed links. */
export async function ensurePosixFileLink(
  input: EnsurePosixFileLinkInput
): Promise<LinkSyncOutcome> {
  const { profileDir, targetPath, sourcePath, geminiRoot, platform, expectedRealPath, owned } =
    input
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(targetPath))
  const live = await validateExternalSource(geminiRoot, sourcePath, 'file')
  if (live.status === 'error') {
    return live
  }
  const effective =
    live.status === 'ok' &&
    expectedRealPath &&
    !isSameLink(live.realPath, expectedRealPath, platform)
      ? reject(`Source changed since scan: ${sourcePath}`)
      : live
  const existing = await lstatIfPresent(targetPath)
  const isLink = Boolean(existing?.isSymbolicLink())
  const rawDest = isLink ? await readLink(targetPath).catch(() => null) : null
  if (effective.status !== 'ok') {
    let detached = false
    if (
      isLink &&
      isManagedTargetLink(rawDest, sourcePath, geminiRoot, platform, expectedRealPath, owned)
    ) {
      await fs.unlink(targetPath)
      detached = true
    }
    return effective.status === 'rejected'
      ? { status: 'rejected', reason: effective.reason, detached }
      : { status: 'absent', detached }
  }
  if (existing && !isLink) {
    return { status: 'preserved' }
  }
  if (isLink) {
    if (await matchesLiveLink(targetPath, [sourcePath, effective.realPath], platform, rawDest)) {
      return { status: 'linked', realPath: effective.realPath }
    }
    await fs.unlink(targetPath)
  }
  await paths.mkdirPrivate(dirname(targetPath))
  await fs.symlink(sourcePath, targetPath, 'file')
  return { status: 'linked', realPath: effective.realPath }
}

/** Revalidates live history dir before linking; detaches unsafe/stale managed links and preserves nonempty dirs. */
export async function ensureHistoryDirLink(
  ctx: HistoryLinkContext,
  link: string,
  dest: string,
  expectedRealPath?: string
): Promise<LinkSyncOutcome> {
  await paths.assertContainedNonSymlinkPath(ctx.dir, dirname(link))
  const live = await validateExternalSource(ctx.geminiRoot, dest, 'dir')
  if (live.status === 'error') {
    return live
  }
  const effective =
    live.status !== 'ok'
      ? live
      : expectedRealPath && !isSameLink(live.realPath, expectedRealPath, ctx.platform)
        ? reject(`Source changed since scan: ${dest}`)
        : isDescendantOrEqualExact(live.realPath, ctx.realProfile)
          ? reject(`Targets profile directory: ${dest}`)
          : live
  const existing = await lstatIfPresent(link)
  const isLink = Boolean(existing?.isSymbolicLink())
  const rawDest = isLink ? await readLink(link).catch(() => null) : null
  if (effective.status !== 'ok') {
    let detached = false
    if (
      isLink &&
      isManagedTargetLink(rawDest, dest, ctx.geminiRoot, ctx.platform, expectedRealPath)
    ) {
      await removeDirectoryLink(link)
      detached = true
    }
    return effective.status === 'rejected'
      ? { status: 'rejected', reason: effective.reason, detached }
      : { status: 'absent', detached }
  }
  if (isLink) {
    if (await matchesLiveLink(link, [dest, effective.realPath], ctx.platform, rawDest)) {
      return { status: 'linked', realPath: effective.realPath }
    }
    await removeDirectoryLink(link)
  } else if (existing) {
    if (!existing.isDirectory()) {
      return { status: 'preserved' }
    }
    const ok = await fs.rmdir(link).then(
      () => true,
      (e: unknown) =>
        isNonEmptyDirError(e) ? false : isDefinitiveAbsence(e) ? true : Promise.reject(e)
    )
    if (!ok) {
      return { status: 'preserved' }
    }
  }
  await paths.mkdirPrivate(dirname(link))
  await fs.symlink(dest, link, ctx.platform === 'win32' ? 'junction' : 'dir')
  return { status: 'linked', realPath: effective.realPath }
}
