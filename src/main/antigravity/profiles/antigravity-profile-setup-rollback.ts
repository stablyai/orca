import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'
import {
  filterMirrorDirForReuse,
  isExcludedCachedCopy,
  type SetupLinkContext
} from './antigravity-profile-setup-guard'

export type PriorOwnedCopy = { bytes: Buffer; mode: number }
export type WrittenCopyRecord = {
  rel: string
  relRoot?: string
  nextHash: string
  prior: PriorOwnedCopy | null
}
export type CopyPassContext = SetupLinkContext & {
  manifest: mirror.BridgeManifest
  initialManifest: Readonly<mirror.BridgeManifest>
  copyOpts: mirror.CopyOptions
  writtenCopies: WrittenCopyRecord[]
}

const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

async function capturePriorOwnedCopy(
  dir: string,
  rel: string,
  manifest: mirror.BridgeManifest
): Promise<PriorOwnedCopy | null> {
  try {
    const target = bridge.joinRel(dir, rel)
    const info = await lstatIfPresent(target)
    if (!info || info.isSymbolicLink() || !info.isFile()) {
      return null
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
    const bytes = hash
      ? await paths.readRegularNoFollowBounded(target, ANTIGRAVITY_SETTINGS_MAX_BYTES)
      : null
    return bytes && sha256Hex(bytes) === hash ? { bytes, mode: Number(info.mode & 0o777n) } : null
  } catch {
    return null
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
    ? await filterMirrorDirForReuse(scanned, ctx.extCtx.geminiRoot, ctx.warnings)
    : { scanned, excludedRels: [] }
  for (const exRel of excludedRels) {
    await mirror
      .sanitizeCopyDestination(ctx.dir, exRel, ctx.manifest, { ...ctx.copyOpts, relRoot: rel })
      .catch(ctx.failPathOrWarn)
  }
  const priors = new Map<string, PriorOwnedCopy | null>()
  for (const f of filtered.files) {
    if (f.bytes && mirror.isCanonicalSubtreeRelPath(f.relPath, rel)) {
      priors.set(f.relPath, await capturePriorOwnedCopy(ctx.dir, f.relPath, ctx.manifest))
    }
  }
  try {
    await mirror.applyScannedMirrorDir(
      ctx.dir,
      rel,
      filtered,
      ctx.manifest,
      ctx.extCtx,
      ctx.warnings
    )
  } catch (e) {
    ctx.failPathOrWarn(e)
  } finally {
    for (const f of filtered.files) {
      const h = f.bytes ? sha256Hex(f.bytes) : null
      if (h && ctx.manifest[f.relPath] === h && ctx.initialManifest[f.relPath] !== h) {
        ctx.writtenCopies.push({
          rel: f.relPath,
          relRoot: rel,
          nextHash: h,
          prior: priors.get(f.relPath) ?? null
        })
      }
    }
  }
}

/** Applies a single copied file with credential recheck, fatal post-write handling, and rollback tracking. */
export async function applyManagedCopyFile(
  ctx: CopyPassContext,
  rel: string,
  read: bridge.BoundedReadOutcome | undefined,
  mode: number,
  removeIfAbsent: boolean
) {
  if (read?.status === 'ok' && (await isExcludedCachedCopy(ctx.extCtx.geminiRoot, read))) {
    ctx.warnings.push(`Excluded credential inode: ${read.realPath}`)
    await mirror
      .sanitizeCopyDestination(ctx.dir, rel, ctx.manifest, ctx.copyOpts)
      .catch(ctx.failPathOrWarn)
    return
  }
  if (read?.status !== 'ok') {
    const op =
      removeIfAbsent && read?.status === 'absent'
        ? mirror.removeOwnedCopyIfUnmodified(ctx.dir, rel, ctx.manifest, ctx.copyOpts)
        : mirror.sanitizeCopyDestination(ctx.dir, rel, ctx.manifest, ctx.copyOpts)
    await op.catch(ctx.failPathOrWarn)
    return
  }
  const [nextHash, prior] = [
    sha256Hex(read.bytes),
    await capturePriorOwnedCopy(ctx.dir, rel, ctx.manifest)
  ]
  try {
    await mirror.writeManagedCopy(ctx.dir, rel, read.bytes, mode, ctx.manifest, ctx.copyOpts)
  } catch (e) {
    ;(e instanceof mirror.BridgeManifestError ? ctx.warn : ctx.recordFatal)(e)
  } finally {
    if (ctx.manifest[rel] === nextHash && ctx.initialManifest[rel] !== nextHash) {
      ctx.writtenCopies.push({ rel, nextHash, prior })
    }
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
        const ro = (rec.prior.mode & 0o222) === 0
        await paths.writeDurableFile(
          target,
          rec.prior.bytes,
          ro && process.platform === 'win32' ? 0o600 : rec.prior.mode || 0o600
        )
        if (ro) {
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
