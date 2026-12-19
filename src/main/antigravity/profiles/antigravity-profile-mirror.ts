import type { BigIntStats } from 'node:fs'
import { dirname } from 'node:path'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import * as bridge from './antigravity-profile-bridge'
import {
  assertManifestCap,
  removeOwnedCopyIfUnmodified,
  writeManagedCopy,
  type CopyOptions
} from './antigravity-profile-copy'
import * as mf from './antigravity-profile-manifest'
import * as paths from './antigravity-profile-paths'
import type { ScannedMirrorDir } from './antigravity-profile-scan'

export * from './antigravity-profile-copy'
export * from './antigravity-profile-manifest'
export * from './antigravity-profile-scan'

const recordId = async (dir: string, rel: string, seenIds: Set<string>) => {
  const id = mf.fileIdentity(await lstatIfPresent(bridge.joinRel(dir, rel)).catch(() => undefined))
  if (id) {
    seenIds.add(id)
  }
}

export async function detachRootDirLinkIfPresent(
  ctx: Pick<mf.TreeOpContext, 'dir' | 'relRoot' | 'extCtx'>,
  fail: boolean
) {
  const rootDst = bridge.joinRel(ctx.dir, ctx.relRoot)
  await paths.assertContainedNonSymlinkPath(ctx.dir, dirname(rootDst))
  const entry = await lstatIfPresent(rootDst).catch((e: unknown) =>
    mf.wrapPathError(fail, `Failed to inspect bridge root ${rootDst}`, e)
  )
  if (!entry?.isSymbolicLink()) {
    return !entry || entry.isDirectory()
  }
  if (await mf.detachExternalLink(rootDst, ctx.extCtx, ctx.relRoot, fail)) {
    return true
  }
  if (fail) {
    throw new paths.AntigravityProfilePathError(`Unexpected symlink at bridge root: ${rootDst}`)
  }
  return false
}

export async function detachObsoleteAncestors(
  ctx: Pick<mf.TreeOpContext, 'dir' | 'relRoot' | 'manifest' | 'extCtx' | 'budget'>,
  relPath: string,
  onOwnedFile?: (ancRel: string) => Promise<void>
) {
  const parts = relPath.split('/')
  for (let i = ctx.relRoot.split('/').length + 1; i < parts.length; i += 1) {
    const ancRel = parts.slice(0, i).join('/')
    const ancPath = bridge.joinRel(ctx.dir, ancRel)
    const entry = await lstatIfPresent(ancPath)
    if (!entry) {
      break
    }
    if (entry.isSymbolicLink()) {
      if (await mf.detachExternalLink(ancPath, ctx.extCtx, ancRel, Boolean(onOwnedFile))) {
        mf.setManifestEntry(ctx.manifest, ancRel, undefined, ctx.budget)
      }
      break
    }
    if (onOwnedFile && entry.isFile() && mf.isOwnedHash(ctx.manifest[ancRel])) {
      await onOwnedFile(ancRel)
      break
    }
  }
}

const isUnseenLink = (ctx: mf.TreeOpContext, rel: string, target: string, ex?: BigIntStats) => {
  const id = mf.fileIdentity(ex)
  return Boolean(ex?.isSymbolicLink()) && !(id && ctx.seenIds?.has(id))
    ? mf.isExternalLinkTarget(target, ctx.extCtx, rel)
    : Promise.resolve(false)
}
const dropLink = async (ctx: mf.TreeOpContext, target: string, rel: string) => {
  await removeDirectoryLink(target)
  await mf.pruneEmptyManagedDirs(ctx.dir, ctx.relRoot, rel)
  mf.setManifestEntry(ctx.manifest, rel, undefined, ctx.budget)
}
const dropAbsentLink = async (ctx: mf.TreeOpContext, rel: string, ex?: BigIntStats) => {
  if (ctx.manifest[rel] !== mf.MANIFEST_LINK_VALUE) {
    return
  }
  if (!ex) {
    await mf.pruneEmptyManagedDirs(ctx.dir, ctx.relRoot, rel)
  }
  mf.setManifestEntry(ctx.manifest, rel, undefined, ctx.budget)
}

export async function detachManagedLink(ctx: mf.TreeOpContext, rel: string) {
  if (!mf.isCanonicalSubtreeRelPath(rel, ctx.relRoot)) {
    return
  }
  const { target, existing } = await mf.inspectTarget(ctx.dir, rel, ctx.relRoot)
  await ((await isUnseenLink(ctx, rel, target, existing))
    ? dropLink(ctx, target, rel)
    : dropAbsentLink(ctx, rel, existing))
}

export async function revalidateUnseenPosixLink(
  ctx: mf.TreeOpContext & { extCtx: mf.ExternalBridgeContext },
  rel: string
) {
  const { target, existing } = await mf.inspectTarget(ctx.dir, rel, ctx.relRoot)
  if (!(await isUnseenLink(ctx, rel, target, existing))) {
    await dropAbsentLink(ctx, rel, existing)
    return
  }
  const check = await bridge.validateExternalTarget(ctx.extCtx.geminiRoot, target, 'file')
  if (check.status === 'rejected' || check.status === 'absent') {
    if (check.status === 'rejected') {
      ctx.warnings?.push(check.reason)
    }
    await dropLink(ctx, target, rel)
  }
}

async function pruneDir(ctx: mf.TreeOpContext, rel: string, rm: (k: string) => Promise<void>) {
  const info = await lstatIfPresent(bridge.joinRel(ctx.dir, rel)).catch(() => undefined)
  if (info?.isDirectory() && !info.isSymbolicLink()) {
    for (const k of Object.keys(ctx.manifest)) {
      if (k.startsWith(`${rel}/`)) {
        await rm(k)
      }
    }
  }
}

/** Applies a scanned Windows mirror with per-entry error isolation and case-alias protection. */
export async function applyScannedMirrorDir(
  dir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: mf.BridgeManifest,
  extCtx?: mf.ExternalBridgeContext,
  warnings: string[] = []
) {
  const [seen, seenIds] = [new Set<string>(), new Set<string>()]
  const [lowerMap, budget] = [new Map<string, string[]>(), mf.createManifestSizeBudget(manifest)]
  const ctx: mf.TreeOpContext = { dir, relRoot, manifest, extCtx, seenIds, warnings, budget }
  const inTree = (r: string) => mf.isCanonicalSubtreeRelPath(r, relRoot)
  if (scanned.status === 'error' || !(await detachRootDirLinkIfPresent(ctx, true))) {
    return
  }
  for (const k of Object.keys(manifest)) {
    if (inTree(k) && mf.isOwnedHash(manifest[k])) {
      const lo = k.toLowerCase()
      const b = lowerMap.get(lo) ?? []
      b.push(k)
      lowerMap.set(lo, b)
    }
  }
  let fatalPath: paths.AntigravityProfilePathError | null = null
  const run = (fn: () => Promise<void>) =>
    fn().catch((e: unknown) => {
      if (e instanceof paths.AntigravityProfilePathError) {
        fatalPath ??= e
      }
      warnings.push(bridge.errorMessage(e))
    })
  const baseOpts = { relRoot, extCtx, budget }
  const rmOwned = (rel: string, seenIdentities?: ReadonlySet<string>) =>
    removeOwnedCopyIfUnmodified(dir, rel, manifest, { ...baseOpts, seenIdentities })
  const writeOpts: CopyOptions = { ...baseOpts, manifestLowerMap: lowerMap, seenKeys: seen }
  for (const { relPath: rel, bytes } of scanned.files) {
    if (inTree(rel)) {
      seen.add(rel)
      if (bytes) {
        await run(async () => {
          await detachObsoleteAncestors(ctx, rel, rmOwned)
          await pruneDir(ctx, rel, (k) => rmOwned(k, seenIds))
          await writeManagedCopy(dir, rel, bytes, 0o600, manifest, writeOpts)
          await recordId(dir, rel, seenIds)
        })
      }
    }
  }
  if (scanned.status !== 'ok' || scanned.complete) {
    for (const rel of Object.keys(manifest)) {
      if (inTree(rel) && !seen.has(rel) && !scanned.skipped.has(rel)) {
        await run(() => rmOwned(rel, seenIds))
      }
    }
  }
  if (fatalPath) {
    throw fatalPath
  }
}

/** Applies a filtered POSIX per-file symlink tree with O(M * depth) rejection cleanup and live revalidation. */
export async function applyScannedPosixLinkDir(
  dir: string,
  relRoot: string,
  scanned: ScannedMirrorDir,
  manifest: mf.BridgeManifest,
  extCtx: mf.ExternalBridgeContext,
  warnings: string[] = []
) {
  const [seen, seenIds] = [new Set<string>(), new Set<string>()]
  const budget = mf.createManifestSizeBudget(manifest)
  const ctx = { dir, relRoot, manifest, extCtx, seenIds, warnings, budget }
  const inTree = (r: string) => mf.isCanonicalSubtreeRelPath(r, relRoot)
  const run = (fn: () => Promise<void>) =>
    fn().catch((e: unknown) => void warnings.push(bridge.errorMessage(e)))
  const detach = (rel: string) => detachManagedLink(ctx, rel)
  const linkVal = mf.MANIFEST_LINK_VALUE
  if (scanned.status !== 'error') {
    if (!(await detachRootDirLinkIfPresent(ctx, false))) {
      warnings.push(`Refusing non-directory bridge root: ${bridge.joinRel(dir, relRoot)}`)
      return
    }
    for (const f of scanned.files) {
      const rel = f.relPath
      if (inTree(rel)) {
        seen.add(rel)
        await run(async () => {
          if (manifest[rel] !== linkVal) {
            assertManifestCap(manifest, { [rel]: linkVal }, budget)
          }
          await detachObsoleteAncestors(ctx, rel)
          await pruneDir(ctx, rel, detach)
          const res = await bridge.ensurePosixFileLink({
            profileDir: dir,
            targetPath: bridge.joinRel(dir, rel),
            sourcePath: f.srcPath,
            geminiRoot: extCtx.geminiRoot,
            platform: extCtx.platform,
            expectedRealPath: f.realPath,
            expectedIdentity: { dev: f.dev, ino: f.ino }
          })
          if (res.status === 'rejected' || res.status === 'error') {
            warnings.push(res.status === 'rejected' ? res.reason : bridge.errorMessage(res.error))
          }
          if (res.status !== 'preserved' && res.status !== 'error') {
            const next = res.status === 'linked' ? linkVal : undefined
            mf.setManifestEntry(manifest, rel, next, budget)
          }
          if (res.status === 'linked' || res.status === 'preserved') {
            await recordId(dir, rel, seenIds)
          }
        })
      }
    }
    for (const rel of scanned.rejected) {
      await run(() => detach(rel))
    }
  }
  const pruneAll = scanned.status !== 'ok' || scanned.complete
  for (const rel of Object.keys(manifest)) {
    if (manifest[rel] === linkVal && inTree(rel)) {
      const drop =
        mf.hasRejectedAncestorOrSelf(rel, scanned.rejected) ||
        (!seen.has(rel) && scanned.status !== 'error' && pruneAll && !scanned.skipped.has(rel))
      if (drop || !seen.has(rel)) {
        await run(() => (drop ? detach(rel) : revalidateUnseenPosixLink(ctx, rel)))
      }
    }
  }
}
