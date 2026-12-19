import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent, removeDirectoryLink } from '../../filesystem/merged-directory-link'
import * as bridge from './antigravity-profile-bridge'
import * as paths from './antigravity-profile-paths'

export type BridgeManifest = Record<string, string>
export type ManifestUpdates = Readonly<Record<string, string | undefined>>
export type ManifestSizeBudget = { rawBytes: number }
export type LoadedBridgeManifest =
  | { status: 'absent' | 'ok'; manifest: BridgeManifest; writable: true }
  | { status: 'unreadable'; manifest: BridgeManifest; writable: false; reason: string }
export type ExternalBridgeContext = {
  userGemini: string
  geminiRoot: bridge.ExternalGeminiRoot
  platform: NodeJS.Platform
}
export type TreeOpContext = {
  dir: string
  relRoot: string
  manifest: BridgeManifest
  extCtx?: ExternalBridgeContext
  seenIds?: ReadonlySet<string>
  warnings?: string[]
  budget?: ManifestSizeBudget
}
export class BridgeManifestError extends Error {}
export const BRIDGE_MANIFEST_MAX_BYTES = 4_194_304
export const MANIFEST_LINK_VALUE = 'symlink'
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const pathErr = (msg: string, cause?: unknown) =>
  new paths.AntigravityProfilePathError(msg, cause === undefined ? undefined : { cause })
const errCode = (e: unknown) =>
  typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
const weight = (k: string, v?: string) =>
  v === undefined ? 0 : Buffer.byteLength(JSON.stringify(k) + JSON.stringify(v), 'utf8') + 2
export const isOwnedHash = (v: unknown): v is string =>
  typeof v === 'string' && SHA256_HEX_RE.test(v)
const isValidVal = (v: unknown): v is string => v === MANIFEST_LINK_VALUE || isOwnedHash(v)
export const isCanonicalBridgeRelPath = (rel: string): boolean => !bridge.isUnsafeRelativePath(rel)
export const isCanonicalSubtreeRelPath = (rel: string, relRoot: string): boolean =>
  isCanonicalBridgeRelPath(relRoot) &&
  isCanonicalBridgeRelPath(rel) &&
  rel.startsWith(`${relRoot}/`)
export const isValidRel = (rel: string, relRoot?: string) =>
  relRoot ? isCanonicalSubtreeRelPath(rel, relRoot) : isCanonicalBridgeRelPath(rel)
export const fileIdentity = (info?: Pick<BigIntStats, 'dev' | 'ino'>): string | null =>
  info && (info.dev !== 0n || info.ino !== 0n) ? `${info.dev}:${info.ino}` : null
/** Exact running byte sum (`max(2, rawBytes)` equals compact JSON UTF-8 byte length). */
export const createManifestSizeBudget = (m: BridgeManifest): ManifestSizeBudget => ({
  rawBytes: Object.entries(m).reduce((sum, [k, v]) => sum + weight(k, v), 1)
})
/** Pre-publish cap check for compact JSON serialization including candidate additions/deletions. */
export function canSerializeManifestWithinCap(
  m: BridgeManifest,
  candidates?: ManifestUpdates,
  b?: ManifestSizeBudget
) {
  let bytes = b?.rawBytes ?? createManifestSizeBudget(m).rawBytes
  for (const [k, next] of Object.entries(candidates ?? {})) {
    bytes += weight(k, next) - weight(k, m[k])
  }
  return Math.max(2, bytes) <= BRIDGE_MANIFEST_MAX_BYTES
}
/** Applies a manifest set/delete while keeping an optional byte budget synchronized. */
export function setManifestEntry(m: BridgeManifest, k: string, v?: string, b?: ManifestSizeBudget) {
  if (b) {
    b.rawBytes += weight(k, v) - weight(k, m[k])
  }
  if (v === undefined) {
    delete m[k]
  } else {
    m[k] = v
  }
}

const normPath = (p: string, plat: NodeJS.Platform) =>
  plat === 'win32' ? p.replace(/^\\\\\?\\|[\\/]+$/g, '').toLowerCase() : resolve(p)
const inRoot = (p: string, root: string, plat: NodeJS.Platform) =>
  isDescendantOrEqualExact(normPath(p, plat), normPath(root, plat))
/** Lexically checks a symlink's immediate target against `~/.gemini`; propagates transient readlink errors. */
export async function isExternalLinkTarget(p: string, ext?: ExternalBridgeContext, rel?: string) {
  if (!ext) {
    return false
  }
  const raw = await fs.readlink(p).then(
    (d) => resolve(dirname(p), d),
    (e: unknown) => (isDefinitiveAbsence(e) || errCode(e) === 'EINVAL' ? null : Promise.reject(e))
  )
  const { userGemini: ug, geminiRoot: gr, platform: pl } = ext
  return (
    raw !== null &&
    (inRoot(raw, ug, pl) ||
      (gr.status === 'ok' && inRoot(raw, gr.realPath, pl)) ||
      (rel !== undefined && normPath(raw, pl) === normPath(bridge.joinRel(ug, rel), pl)))
  )
}

/** O(depth) ancestor-segment check against rejected paths without scanning the full rejected set. */
export function hasRejectedAncestorOrSelf(rel: string, rejected: ReadonlySet<string>): boolean {
  for (let c = rejected.size ? rel : ''; c; c = c.slice(0, Math.max(0, c.lastIndexOf('/')))) {
    if (rejected.has(c)) {
      return true
    }
  }
  return false
}
export async function inspectTarget(dir: string, rel: string, relRoot?: string) {
  if (!isValidRel(rel, relRoot)) {
    throw pathErr(`Invalid bridge relative path: ${rel}`)
  }
  const target = bridge.joinRel(dir, rel)
  const rootDir = relRoot ? bridge.joinRel(dir, relRoot) : null
  if (rootDir && (target === rootDir || !isDescendantOrEqualExact(target, rootDir))) {
    throw pathErr(`Bridge target escapes ${relRoot}: ${rel}`)
  }
  await paths.assertContainedNonSymlinkPath(dir, dirname(target))
  const existing = await lstatIfPresent(target)
  return { target, existing, isRegular: Boolean(existing?.isFile() && !existing.isSymbolicLink()) }
}
export const wrapPathError = (failClosed: boolean, msg: string, e: unknown): never => {
  if (e instanceof paths.AntigravityProfilePathError || !failClosed) {
    throw e
  }
  throw pathErr(`${msg}: ${bridge.errorMessage(e)}`, e)
}
export async function detachExternalLink(
  p: string,
  ext: ExternalBridgeContext | undefined,
  rel: string,
  fail: boolean
) {
  try {
    if (!(await isExternalLinkTarget(p, ext, rel))) {
      return false
    }
    await removeDirectoryLink(p).catch((e: unknown) =>
      isDefinitiveAbsence(e) ? undefined : Promise.reject(e)
    )
    return true
  } catch (e) {
    return wrapPathError(fail, `Failed to detach symlink ${p}`, e)
  }
}
export async function detachRootDirLinkIfPresent(
  ctx: Pick<TreeOpContext, 'dir' | 'relRoot' | 'extCtx'>,
  fail: boolean
) {
  const rootDst = bridge.joinRel(ctx.dir, ctx.relRoot)
  await paths.assertContainedNonSymlinkPath(ctx.dir, dirname(rootDst))
  const entry = await lstatIfPresent(rootDst).catch((e: unknown) =>
    wrapPathError(fail, `Failed to inspect bridge root ${rootDst}`, e)
  )
  if (!entry?.isSymbolicLink()) {
    return !entry || entry.isDirectory()
  }
  if (await detachExternalLink(rootDst, ctx.extCtx, ctx.relRoot, fail)) {
    return true
  }
  if (fail) {
    throw pathErr(`Unexpected symlink at bridge root: ${rootDst}`)
  }
  return false
}

export async function detachObsoleteAncestors(
  ctx: Pick<TreeOpContext, 'dir' | 'relRoot' | 'manifest' | 'extCtx' | 'budget'>,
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
      if (await detachExternalLink(ancPath, ctx.extCtx, ancRel, Boolean(onOwnedFile))) {
        setManifestEntry(ctx.manifest, ancRel, undefined, ctx.budget)
      }
      break
    }
    if (onOwnedFile && entry.isFile() && isOwnedHash(ctx.manifest[ancRel])) {
      await onOwnedFile(ancRel)
      break
    }
  }
}

/** Removes now-empty managed ancestor directories below `relRoot`, preserving private children. */
export async function pruneEmptyManagedDirs(dir: string, relRoot: string | undefined, rel: string) {
  const parts = relRoot && isCanonicalSubtreeRelPath(rel, relRoot) ? rel.split('/') : []
  for (let i = parts.length - 1; i > (relRoot ? relRoot.split('/').length : 0); i -= 1) {
    const anc = bridge.joinRel(dir, parts.slice(0, i).join('/'))
    const info = await lstatIfPresent(anc).catch(() => undefined)
    if (!info?.isDirectory() || info.isSymbolicLink()) {
      break
    }
    try {
      await fs.rmdir(anc)
    } catch {
      break
    }
  }
}

const isUnseenLink = (ctx: TreeOpContext, rel: string, target: string, ex?: BigIntStats) => {
  const id = fileIdentity(ex)
  return Boolean(ex?.isSymbolicLink()) && !(id && ctx.seenIds?.has(id))
    ? isExternalLinkTarget(target, ctx.extCtx, rel)
    : Promise.resolve(false)
}
const dropLink = async (ctx: TreeOpContext, target: string, rel: string) => {
  await removeDirectoryLink(target)
  await pruneEmptyManagedDirs(ctx.dir, ctx.relRoot, rel)
  setManifestEntry(ctx.manifest, rel, undefined, ctx.budget)
}
export async function detachManagedLink(ctx: TreeOpContext, rel: string) {
  if (!isCanonicalSubtreeRelPath(rel, ctx.relRoot)) {
    return
  }
  const { target, existing } = await inspectTarget(ctx.dir, rel, ctx.relRoot)
  if (await isUnseenLink(ctx, rel, target, existing)) {
    await dropLink(ctx, target, rel)
  } else if (ctx.manifest[rel] === MANIFEST_LINK_VALUE) {
    setManifestEntry(ctx.manifest, rel, undefined, ctx.budget)
  }
}
export async function revalidateUnseenPosixLink(
  ctx: TreeOpContext & { extCtx: ExternalBridgeContext },
  rel: string
) {
  const { target, existing } = await inspectTarget(ctx.dir, rel, ctx.relRoot)
  if (!(await isUnseenLink(ctx, rel, target, existing))) {
    setManifestEntry(ctx.manifest, rel, undefined, ctx.budget)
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

const statManifest = async (profileDir: string) => {
  const p = join(profileDir, bridge.BRIDGE_MANIFEST_FILE)
  await paths.assertContainedNonSymlinkPath(profileDir, p)
  const entry = await lstatIfPresent(p)
  return { p, entry, isRegular: Boolean(entry?.isFile() && !entry.isSymbolicLink()) }
}
/** Loads the bridge manifest, distinguishing definitive absence from unreadable/corrupt/oversized state. */
export async function loadBridgeManifest(profileDir: string): Promise<LoadedBridgeManifest> {
  try {
    const { p, entry, isRegular } = await statManifest(profileDir)
    if (!entry) {
      return { status: 'absent', manifest: {}, writable: true }
    }
    if (!isRegular) {
      throw new Error(`Bridge manifest is not a regular file: ${p}`)
    }
    const raw = (await paths.readRegularNoFollowBounded(p, BRIDGE_MANIFEST_MAX_BYTES)).toString(
      'utf8'
    )
    const obj: unknown = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error(`Bridge manifest is not a JSON object: ${p}`)
    }
    const ok = Object.entries(obj).filter(
      (e): e is [string, string] => isCanonicalBridgeRelPath(e[0]) && isValidVal(e[1])
    )
    return { status: 'ok', manifest: Object.fromEntries(ok), writable: true }
  } catch (e) {
    return isDefinitiveAbsence(e)
      ? { status: 'absent', manifest: {}, writable: true }
      : { status: 'unreadable', manifest: {}, writable: false, reason: bridge.errorMessage(e) }
  }
}
/** Saves a compact bridge manifest within the matching reloadable size cap. */
export async function saveBridgeManifest(profileDir: string, manifest: BridgeManifest) {
  const { p, entry, isRegular } = await statManifest(profileDir)
  if (entry && !isRegular) {
    throw pathErr(`Bridge manifest is not a regular file: ${p}`)
  }
  const payload = Buffer.from(JSON.stringify(manifest), 'utf8')
  if (payload.length > BRIDGE_MANIFEST_MAX_BYTES) {
    throw new BridgeManifestError(`Bridge manifest exceeds ${BRIDGE_MANIFEST_MAX_BYTES} byte limit`)
  }
  await paths.writeDurableFile(p, payload, 0o600)
}
