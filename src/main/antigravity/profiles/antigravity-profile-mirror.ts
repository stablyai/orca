import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as mf from './antigravity-profile-manifest'
import * as paths from './antigravity-profile-paths'
import type { ScannedMirrorDir } from './antigravity-profile-scan'

export * from './antigravity-profile-manifest'
export * from './antigravity-profile-scan'
export type CopyOptions = {
  relRoot?: string
  extCtx?: mf.ExternalBridgeContext
  manifestLowerMap?: Map<string, string[]>
  seenIdentities?: ReadonlySet<string>
  budget?: mf.ManifestSizeBudget
}
const pathErr = (m: string) => new paths.AntigravityProfilePathError(m)
const sha256Hex = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const readReg = (p: string) =>
  paths.readRegularNoFollowBounded(p, ANTIGRAVITY_SETTINGS_MAX_BYTES).catch(() => null)
const isRO = (m: number) => (m & 0o222) === 0
const isROStat = (info: Pick<BigIntStats, 'mode'>) => isRO(Number(info.mode))
const matchesMode = (info: Pick<BigIntStats, 'mode'>, m: number) =>
  process.platform === 'win32' ? isROStat(info) === isRO(m) : Number(info.mode & 0o777n) === m
const sameId = async (dir: string, rel: string, id: string) =>
  mf.fileIdentity(await lstatIfPresent(bridge.joinRel(dir, rel))) === id
const recordId = async (dir: string, rel: string, seenIds: Set<string>) => {
  const id = mf.fileIdentity(await lstatIfPresent(bridge.joinRel(dir, rel)).catch(() => undefined))
  if (id) {
    seenIds.add(id)
  }
}
function assertCap(m: mf.BridgeManifest, u: mf.ManifestUpdates, b?: mf.ManifestSizeBudget) {
  if (!mf.canSerializeManifestWithinCap(m, u, b)) {
    throw new mf.BridgeManifestError('Bridge manifest size limit exceeded')
  }
}
async function withWritable(p: string, ex: BigIntStats | undefined, fn: () => Promise<void>) {
  const ro = Boolean(ex && ex.nlink <= 1n && isROStat(ex))
  if (ro) {
    await fs.chmod(p, 0o600)
  }
  try {
    await fn()
  } catch (e) {
    if (ro) {
      const m = process.platform === 'win32' ? 0o444 : Number(ex?.mode ?? 0n) & 0o777 || 0o444
      await fs.chmod(p, m).catch(() => undefined)
    }
    throw e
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
/** Detaches a copy-destination symlink targeting `~/.gemini`; fails closed on unexpected links or detach errors. */
export async function sanitizeCopyDestination(
  dir: string,
  rel: string,
  manifest: mf.BridgeManifest,
  opts?: CopyOptions
) {
  const res = await mf
    .inspectTarget(dir, rel, opts?.relRoot)
    .catch((e: unknown) => mf.wrapPathError(true, `Failed to inspect copy destination ${rel}`, e))
  if (!res.existing?.isSymbolicLink()) {
    return { ...res, detached: false }
  }
  if (await mf.detachExternalLink(res.target, opts?.extCtx, rel, true)) {
    if (manifest[rel] === mf.MANIFEST_LINK_VALUE) {
      mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
    }
    return { target: res.target, existing: undefined, isRegular: false, detached: true }
  }
  throw pathErr(`Unexpected symlink at copy destination: ${res.target}`)
}

/** Writes a managed copy inside `profileDir`, preserving private edits, shared inodes, and manifest cap. */
export async function writeManagedCopy(
  dir: string,
  rel: string,
  bytes: Buffer,
  mode: number,
  manifest: mf.BridgeManifest,
  opts?: CopyOptions
) {
  if (!mf.isValidRel(rel, opts?.relRoot)) {
    return
  }
  const { target, existing, isRegular } = await sanitizeCopyDestination(dir, rel, manifest, opts)
  let [ownerKey, cur]: [string, Buffer | null] = [rel, null]
  if (existing) {
    if (!isRegular) {
      throw pathErr(`Non-regular copy destination: ${target}`)
    }
    const id = mf.fileIdentity(existing)
    if (!mf.isOwnedHash(manifest[rel]) && id) {
      for (const a of opts?.manifestLowerMap?.get(rel.toLowerCase()) ?? []) {
        if (a !== rel && mf.isOwnedHash(manifest[a]) && (await sameId(dir, a, id))) {
          ownerKey = a
          break
        }
      }
    }
    cur = mf.isOwnedHash(manifest[ownerKey]) ? await readReg(target) : null
    if (!cur || sha256Hex(cur) !== manifest[ownerKey]) {
      return
    }
  }
  const [nextHash, budget] = [sha256Hex(bytes), opts?.budget]
  const upd = ownerKey !== rel ? { [ownerKey]: undefined, [rel]: nextHash } : { [rel]: nextHash }
  assertCap(manifest, upd, budget)
  if (existing && cur?.equals(bytes) && (matchesMode(existing, mode) || existing.nlink <= 1n)) {
    if (!matchesMode(existing, mode)) {
      await fs.chmod(target, mode)
    }
  } else {
    await withWritable(target, existing, async () => {
      await paths.mkdirPrivate(dirname(target))
      const wMode = isRO(mode) && process.platform === 'win32' ? 0o600 : mode
      await paths.writeDurableFile(target, bytes, wMode)
      if (isRO(mode)) {
        await fs.chmod(target, mode)
      }
    })
  }
  for (const [k, v] of Object.entries(upd)) {
    mf.setManifestEntry(manifest, k, v, budget)
  }
}
/** Removes a managed copy ONLY if Orca owns its key, bytes match, and it is not a live case alias. */
export async function removeOwnedCopyIfUnmodified(
  dir: string,
  rel: string,
  manifest: mf.BridgeManifest,
  opts?: CopyOptions
) {
  if (!mf.isValidRel(rel, opts?.relRoot)) {
    return
  }
  const s = await sanitizeCopyDestination(dir, rel, manifest, opts)
  if (s.detached) {
    await mf.pruneEmptyManagedDirs(dir, opts?.relRoot, rel)
  }
  const [expected, id] = [manifest[rel], mf.fileIdentity(s.existing)]
  if (
    expected === mf.MANIFEST_LINK_VALUE ||
    (mf.isOwnedHash(expected) && (!s.existing || Boolean(id && opts?.seenIdentities?.has(id))))
  ) {
    mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
    return
  }
  const cur = mf.isOwnedHash(expected) && s.isRegular ? await readReg(s.target) : null
  if (cur && sha256Hex(cur) === expected) {
    await withWritable(s.target, s.existing, () => fs.rm(s.target, { force: true }))
    mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
    await mf.pruneEmptyManagedDirs(dir, opts?.relRoot, rel)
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
  if (scanned.status === 'error' || !(await mf.detachRootDirLinkIfPresent(ctx, true))) {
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
  const writeOpts: CopyOptions = { ...baseOpts, manifestLowerMap: lowerMap }
  for (const { relPath: rel, bytes } of scanned.files) {
    if (inTree(rel)) {
      seen.add(rel)
      if (bytes) {
        await run(async () => {
          await mf.detachObsoleteAncestors(ctx, rel, rmOwned)
          await pruneDir(ctx, rel, (k) => rmOwned(k, seenIds))
          await writeManagedCopy(dir, rel, bytes, 0o600, manifest, writeOpts)
        })
        await recordId(dir, rel, seenIds)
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
  const detach = (rel: string) => mf.detachManagedLink(ctx, rel)
  const linkVal = mf.MANIFEST_LINK_VALUE
  if (scanned.status !== 'error') {
    if (!(await mf.detachRootDirLinkIfPresent(ctx, false))) {
      warnings.push(`Refusing non-directory bridge root: ${bridge.joinRel(dir, relRoot)}`)
      return
    }
    for (const f of scanned.files) {
      const rel = f.relPath
      if (inTree(rel)) {
        seen.add(rel)
        await run(async () => {
          if (manifest[rel] !== linkVal) {
            assertCap(manifest, { [rel]: linkVal }, budget)
          }
          await mf.detachObsoleteAncestors(ctx, rel)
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
        })
        await recordId(dir, rel, seenIds)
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
        await run(() => (drop ? detach(rel) : mf.revalidateUnseenPosixLink(ctx, rel)))
      }
    }
  }
}
