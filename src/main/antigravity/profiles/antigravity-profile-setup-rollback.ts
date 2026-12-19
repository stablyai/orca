import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import * as durable from '../../filesystem/durable-file-write'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { FileTooLargeError } from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'
import * as guard from './antigravity-profile-setup-guard'

export type PriorOwnedCopy = { bytes: Buffer; mode: number }
export type WrittenCopyRecord = {
  rel: string
  relRoot?: string
  nextHash: string
  prior: PriorOwnedCopy | null
}
export type CopyPassContext = guard.SetupLinkContext & {
  manifest: mirror.BridgeManifest
  initialManifest: Readonly<mirror.BridgeManifest>
  copyOpts: mirror.CopyOptions
  writtenCopies: WrittenCopyRecord[]
}
type PriorSnapshot = PriorOwnedCopy | 'absent' | 'private'

const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const isRO = (m: number) => (m & 0o222) === 0
const wModeFor = (m: number) => (isRO(m) && process.platform === 'win32' ? 0o600 : m)
const isEexist = (e: unknown) =>
  typeof e === 'object' && e !== null && 'code' in e && e.code === 'EEXIST'
const recordCopyError = (ctx: CopyPassContext, e: unknown) =>
  (e instanceof paths.AntigravityProfilePathError ? ctx.failPathOrWarn : ctx.recordFatal)(e)

function pushWritten(
  ctx: CopyPassContext,
  rel: string,
  nextHash: string | null,
  snap: PriorSnapshot,
  relRoot?: string
) {
  if (
    nextHash &&
    ctx.manifest[rel] === nextHash &&
    ctx.initialManifest[rel] !== nextHash &&
    snap !== 'private'
  ) {
    ctx.writtenCopies.push({ rel, relRoot, nextHash, prior: snap === 'absent' ? null : snap })
  }
}

async function capturePriorOwnedCopy(
  dir: string,
  rel: string,
  manifest: mirror.BridgeManifest
): Promise<PriorSnapshot> {
  const target = bridge.joinRel(dir, rel)
  const info = await lstatIfPresent(target)
  if (!info || info.isSymbolicLink()) {
    return 'absent'
  }
  if (!info.isFile()) {
    return 'private'
  }
  let hash = mirror.isOwnedHash(manifest[rel]) ? manifest[rel] : undefined
  const id = hash ? null : mirror.fileIdentity(info)
  if (!hash && id) {
    const lo = rel.toLowerCase()
    for (const [k, v] of Object.entries(manifest)) {
      if (k !== rel && k.toLowerCase() === lo && mirror.isOwnedHash(v)) {
        if (mirror.fileIdentity(await lstatIfPresent(bridge.joinRel(dir, k))) === id) {
          hash = v
          break
        }
      }
    }
  }
  if (!hash) {
    return 'private'
  }
  try {
    const bytes = await paths.readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    return sha256Hex(bytes) === hash ? { bytes, mode: Number(info.mode & 0o777n) } : 'private'
  } catch (e) {
    if (isDefinitiveAbsence(e) || e instanceof FileTooLargeError) {
      return isDefinitiveAbsence(e) ? 'absent' : 'private'
    }
    throw e
  }
}

/** Applies a Windows mirror directory with non-mutating reuse filtering and rollback tracking. */
export async function applyWindowsMirrorDir(
  ctx: CopyPassContext,
  rel: string,
  scanned: mirror.ScannedMirrorDir,
  isReused: boolean
) {
  const { scanned: filtered, excludedRels } = isReused
    ? await guard.filterMirrorDirForReuse(scanned, ctx.extCtx.geminiRoot, ctx.warnings)
    : { scanned, excludedRels: [] }
  for (const exRel of excludedRels) {
    const opts = { ...ctx.copyOpts, relRoot: rel }
    await mirror
      .sanitizeCopyDestination(ctx.dir, exRel, ctx.manifest, opts)
      .catch(ctx.failPathOrWarn)
  }
  const priors = new Map<string, PriorSnapshot>()
  try {
    const rootInfo = await lstatIfPresent(bridge.joinRel(ctx.dir, rel))
    if (rootInfo && !rootInfo.isSymbolicLink() && rootInfo.isDirectory()) {
      for (const f of filtered.files) {
        if (f.bytes && mirror.isCanonicalSubtreeRelPath(f.relPath, rel)) {
          priors.set(f.relPath, await capturePriorOwnedCopy(ctx.dir, f.relPath, ctx.manifest))
        }
      }
    }
  } catch (e) {
    recordCopyError(ctx, e)
    return
  }
  const { dir, manifest, extCtx, warnings } = ctx
  try {
    await mirror.applyScannedMirrorDir(dir, rel, filtered, manifest, extCtx, warnings)
  } catch (e) {
    ctx.failPathOrWarn(e)
  } finally {
    for (const f of filtered.files) {
      const snap = priors.get(f.relPath) ?? 'absent'
      pushWritten(ctx, f.relPath, f.bytes ? sha256Hex(f.bytes) : null, snap, rel)
    }
  }
}

/** Applies a single copied file with credential recheck, fatal post-write handling, and rollback tracking. */
export async function applyManagedCopyFile(
  ctx: CopyPassContext,
  rel: string,
  read: bridge.BoundedReadOutcome | undefined,
  mode: number
) {
  if (read?.status === 'ok' && (await guard.isExcludedCachedCopy(ctx.extCtx.geminiRoot, read))) {
    ctx.warnings.push(`Excluded credential inode: ${read.realPath}`)
    await mirror
      .sanitizeCopyDestination(ctx.dir, rel, ctx.manifest, ctx.copyOpts)
      .catch(ctx.failPathOrWarn)
    return
  }
  if (read?.status !== 'ok') {
    const fn =
      read?.status === 'absent'
        ? mirror.removeOwnedCopyIfUnmodified
        : mirror.sanitizeCopyDestination
    await fn(ctx.dir, rel, ctx.manifest, ctx.copyOpts).catch(ctx.failPathOrWarn)
    return
  }
  let snap: PriorSnapshot
  try {
    snap = await capturePriorOwnedCopy(ctx.dir, rel, ctx.manifest)
  } catch (e) {
    recordCopyError(ctx, e)
    return
  }
  const nextHash = sha256Hex(read.bytes)
  try {
    await mirror.writeManagedCopy(ctx.dir, rel, read.bytes, mode, ctx.manifest, ctx.copyOpts)
  } catch (e) {
    ;(e instanceof mirror.BridgeManifestError ? ctx.warn : ctx.recordFatal)(e)
  } finally {
    pushWritten(ctx, rel, nextHash, snap)
  }
}

async function createFileExclusive(target: string, bytes: Buffer, mode: number): Promise<boolean> {
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let handle = await fs
    .open(target, flags, mode)
    .catch((e: unknown) => (isEexist(e) ? null : Promise.reject(e)))
  if (!handle) {
    return false
  }
  try {
    await handle.writeFile(bytes)
    await handle.datasync()
    await handle.close()
    handle = null
    return true
  } catch (e) {
    await handle?.close().catch(() => undefined)
    await fs.rm(target, { force: true }).catch(() => undefined)
    throw e
  }
}

/** Seeds a one-time durable profile file when absent; never overwrites or removes an existing regular file. */
export async function applySeedOnceFile(
  ctx: CopyPassContext,
  rel: string,
  read: bridge.BoundedReadOutcome | undefined,
  mode: number
) {
  try {
    const dst = await mirror.sanitizeCopyDestination(ctx.dir, rel, ctx.manifest, ctx.copyOpts)
    if (dst.existing) {
      if (!dst.isRegular) {
        throw new paths.AntigravityProfilePathError(`Non-regular copy destination: ${dst.target}`)
      }
      return
    }
    if (read?.status !== 'ok') {
      return
    }
    if (await guard.isExcludedCachedCopy(ctx.extCtx.geminiRoot, read)) {
      ctx.warnings.push(`Excluded credential inode: ${read.realPath}`)
      return
    }
    await paths.mkdirPrivate(dirname(dst.target))
    const tmp = durable.durableWriteTempPath(dst.target)
    let published = false
    try {
      await durable.writeTempFileDurable(tmp, read.bytes, wModeFor(mode))
      published = await fs.link(tmp, dst.target).then(
        () => true,
        (e: unknown) =>
          isEexist(e)
            ? false
            : isHardLinkUnsupported(e)
              ? createFileExclusive(dst.target, read.bytes, isRO(mode) ? 0o600 : mode)
              : Promise.reject(e)
      )
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
    }
    if (published) {
      if (isRO(mode)) {
        await fs.chmod(dst.target, mode)
      }
      await durable.syncDirectory(dirname(dst.target))
    }
  } catch (e) {
    recordCopyError(ctx, e)
  }
}

async function rollbackWrittenCopies(dir: string, records: readonly WrittenCopyRecord[]) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i]
    try {
      const target = bridge.joinRel(dir, rec.rel)
      await paths.assertContainedNonSymlinkPath(dir, dirname(target))
      const info = await lstatIfPresent(target)
      if (!info || info.isSymbolicLink() || !info.isFile()) {
        continue
      }
      const live = await paths.readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES)
      if (sha256Hex(live) !== rec.nextHash) {
        continue
      }
      if (info.nlink <= 1n && (Number(info.mode) & 0o222) === 0) {
        await fs.chmod(target, 0o600)
      }
      if (rec.prior === null) {
        await fs.rm(target, { force: true })
        await mirror.pruneEmptyManagedDirs(dir, rec.relRoot, rec.rel)
      } else {
        await paths.writeDurableFile(target, rec.prior.bytes, wModeFor(rec.prior.mode || 0o600))
        if (isRO(rec.prior.mode)) {
          await fs.chmod(target, rec.prior.mode)
        }
      }
    } catch {
      // Best-effort per entry so one rollback error does not skip restoring remaining copies.
    }
  }
}

/** Saves modified manifest entries or conditionally rolls back copies written in this pass; preserves both errors. */
export async function saveManifestOrRollback(
  dir: string,
  manifest: mirror.BridgeManifest,
  beforeJson: string,
  writtenCopies: readonly WrittenCopyRecord[],
  primaryError?: unknown
) {
  if (JSON.stringify(manifest) === beforeJson) {
    return
  }
  try {
    await mirror.saveBridgeManifest(dir, manifest)
  } catch (saveError) {
    await rollbackWrittenCopies(dir, writtenCopies).catch(() => undefined)
    if (primaryError !== undefined) {
      throw new AggregateError(
        [primaryError, saveError],
        `${bridge.errorMessage(primaryError)}; failed to save bridge manifest: ${bridge.errorMessage(saveError)}`
      )
    }
    throw saveError
  }
}
