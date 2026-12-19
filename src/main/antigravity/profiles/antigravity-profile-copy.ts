import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as bridge from './antigravity-profile-bridge'
import * as mf from './antigravity-profile-manifest'
import * as paths from './antigravity-profile-paths'

export type CopyOptions = {
  relRoot?: string
  extCtx?: mf.ExternalBridgeContext
  manifestLowerMap?: Map<string, string[]>
  seenIdentities?: ReadonlySet<string>
  seenKeys?: Set<string>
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

export function assertManifestCap(
  m: mf.BridgeManifest,
  u: mf.ManifestUpdates,
  b?: mf.ManifestSizeBudget
) {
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
    if (ownerKey !== rel) {
      opts?.seenKeys?.add(ownerKey)
    }
  }
  const [nextHash, budget] = [sha256Hex(bytes), opts?.budget]
  const upd = ownerKey !== rel ? { [ownerKey]: undefined, [rel]: nextHash } : { [rel]: nextHash }
  assertManifestCap(manifest, upd, budget)
  const commit = () => {
    for (const [k, v] of Object.entries(upd)) {
      mf.setManifestEntry(manifest, k, v, budget)
    }
  }
  if (existing && cur?.equals(bytes) && (matchesMode(existing, mode) || existing.nlink <= 1n)) {
    commit()
    if (!matchesMode(existing, mode)) {
      await fs.chmod(target, mode)
    }
    return
  }
  await withWritable(target, existing, async () => {
    await paths.mkdirPrivate(dirname(target))
    const wMode = isRO(mode) && process.platform === 'win32' ? 0o600 : mode
    await paths.writeDurableFile(target, bytes, wMode)
  })
  commit()
  if (isRO(mode)) {
    await fs.chmod(target, mode)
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
  const prev = manifest[rel]
  const s = await sanitizeCopyDestination(dir, rel, manifest, opts)
  const [expected, id] = [manifest[rel], mf.fileIdentity(s.existing)]
  if (!s.existing && (s.detached || prev === mf.MANIFEST_LINK_VALUE || mf.isOwnedHash(expected))) {
    try {
      await mf.pruneEmptyManagedDirs(dir, opts?.relRoot, rel)
    } catch (e) {
      if (prev !== undefined && manifest[rel] === undefined) {
        mf.setManifestEntry(manifest, rel, prev, opts?.budget)
      }
      throw e
    }
    if (manifest[rel] !== undefined) {
      mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
    }
    return
  }
  if (
    expected === mf.MANIFEST_LINK_VALUE ||
    (mf.isOwnedHash(expected) && Boolean(id && opts?.seenIdentities?.has(id)))
  ) {
    mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
    return
  }
  const cur = mf.isOwnedHash(expected) && s.isRegular ? await readReg(s.target) : null
  if (cur && sha256Hex(cur) === expected) {
    await withWritable(s.target, s.existing, () => fs.rm(s.target, { force: true }))
    await mf.pruneEmptyManagedDirs(dir, opts?.relRoot, rel)
    mf.setManifestEntry(manifest, rel, undefined, opts?.budget)
  }
}
