import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

export type SetupLinkContext = {
  dir: string
  extCtx: mirror.ExternalBridgeContext
  warnings: string[]
  warn: (e: unknown) => void
  recordFatal: (e: unknown) => void
  failPathOrWarn: (e: unknown) => void
}

const pathErr = (msg: string, cause?: unknown) =>
  new paths.AntigravityProfilePathError(msg, cause === undefined ? undefined : { cause })
const fold = (p: NodeJS.Platform) =>
  p === 'win32' || p === 'darwin' || process.platform === 'win32' || process.platform === 'darwin'
const norm = (p: string, plat: NodeJS.Platform) =>
  fold(plat) ? resolve(p).toLowerCase() : resolve(p)
const failInspect = (rel: string) => (e: unknown) =>
  mirror.wrapPathError(true, `Failed to inspect ${rel}`, e)

/** Resolves the canonical queue lock key from the nearest existing ancestor; fails closed on I/O errors. */
export async function resolveProfileQueueKey(
  userDataDir: string,
  accountId: string,
  platform: NodeJS.Platform
): Promise<string> {
  const abs = resolve(paths.antigravityProfileDir(userDataDir, accountId))
  for (let cur = abs; ;) {
    try {
      const real = await fs.realpath(cur)
      const full = cur === abs ? real : join(real, relative(cur, abs))
      return fold(platform) ? full.toLowerCase() : full
    } catch (e) {
      if (!isDefinitiveAbsence(e)) {
        throw pathErr(`Failed to canonicalize lock path ${cur}: ${bridge.errorMessage(e)}`, e)
      }
    }
    const parent = dirname(cur)
    if (parent === cur) {
      throw pathErr(`Failed to resolve canonical ancestor for ${abs}`)
    }
    cur = parent
  }
}

/** Rejects a reused external bridge scan whose home directory or platform does not match the caller. */
export function assertExternalBridgeMatches(
  scan: { userHome: string; userGemini: string; platform: NodeJS.Platform },
  userHome: string,
  platform: NodeJS.Platform
) {
  const home = resolve(userHome)
  if (scan.platform !== platform) {
    throw pathErr(`External bridge scan platform (${scan.platform}) does not match ${platform}`)
  }
  if (
    norm(scan.userHome, platform) !== norm(home, platform) ||
    norm(scan.userGemini, platform) !== norm(join(home, '.gemini'), platform)
  ) {
    throw pathErr('External bridge scan userHome does not match target userHome')
  }
}

/** Read-only pre-check for an existing profile so unreadable manifests avoid directory mutations. */
export async function precheckExistingProfile(u: string, acct: string, userHome: string) {
  const [root, profileDir] = [
    paths.antigravityProfilesRoot(u),
    paths.antigravityProfileDir(u, acct)
  ]
  const appDataDir = paths.antigravityProfileAppDataDir(profileDir)
  await paths.assertContainedNonSymlinkPath(resolve(u), appDataDir)
  for (const h of new Set([homedir(), userHome])) {
    await paths.assertDistinctFromExternalGeminiDir(root, h)
    await paths.assertDistinctFromExternalGeminiDir(profileDir, h)
  }
  const pInfo = await lstatIfPresent(profileDir)
  if (!pInfo) {
    return { profileDir, appDataDir, loaded: null }
  }
  if (pInfo.isSymbolicLink() || !pInfo.isDirectory()) {
    throw pathErr(`Expected directory at ${profileDir}`)
  }
  const aInfo = await lstatIfPresent(appDataDir)
  if (aInfo && (aInfo.isSymbolicLink() || !aInfo.isDirectory())) {
    throw pathErr(`Expected directory at ${appDataDir}`)
  }
  return { profileDir, appDataDir, loaded: await mirror.loadBridgeManifest(profileDir) }
}

/** Verifies read-only safety during manifest lockout without writing, chmodding, or detaching anything. */
export async function assertLockoutProfileSafe(
  dir: string,
  platform: NodeJS.Platform,
  geminiRoot: bridge.ExternalGeminiRoot,
  mirrors: ReadonlyMap<string, mirror.ScannedMirrorDir>,
  targets: { copies: readonly string[]; dirs: readonly string[]; history: readonly string[] }
) {
  const noLink = async (rel: string, relRoot?: string) => {
    const { target, existing } = await mirror
      .inspectTarget(dir, rel, relRoot)
      .catch(failInspect(rel))
    if (existing?.isSymbolicLink()) {
      throw pathErr(`Unsafe symlink at copy destination during manifest lockout: ${target}`)
    }
  }
  for (const rel of targets.copies) {
    await noLink(rel)
  }
  if (platform === 'win32') {
    for (const root of targets.dirs) {
      await noLink(root)
      for (const f of mirrors.get(root)?.files ?? []) {
        await noLink(f.relPath, root)
      }
    }
  }
  const realProfile = await fs.realpath(dir).catch(failInspect(dir))
  for (const rel of targets.history) {
    const { target, existing } = await mirror.inspectTarget(dir, rel).catch(failInspect(rel))
    if (existing?.isSymbolicLink()) {
      const c = await bridge.validateExternalTarget(geminiRoot, target, 'dir')
      if (c.status !== 'ok' || isDescendantOrEqualExact(c.realPath, realProfile)) {
        throw pathErr(`Unsafe or unverifiable history link during manifest lockout: ${target}`)
      }
    }
  }
}

/** Re-applies live credential inode policy (including incomplete coverage nlink checks) to cached copies. */
export async function isExcludedCachedCopy(
  geminiRoot: bridge.ExternalGeminiRoot,
  entry: { realPath: string; dev: bigint; ino: bigint }
): Promise<boolean> {
  if (geminiRoot.status !== 'ok') {
    return false
  }
  const id = mirror.fileIdentity(entry)
  if (id !== null && geminiRoot.excludedInodes.inodes.has(id)) {
    return true
  }
  if (id !== null && geminiRoot.excludedInodes.complete) {
    return false
  }
  try {
    const live = await fs.lstat(entry.realPath, { bigint: true })
    return !live.isFile() ||
      live.isSymbolicLink() ||
      live.dev !== entry.dev ||
      live.ino !== entry.ino
      ? true
      : bridge.hasExcludedCredentialInode(geminiRoot, live)
  } catch {
    return true
  }
}

/** Filters excluded entries out of a reused Windows mirror scan without mutating the shared scan object. */
export async function filterMirrorDirForReuse(
  scanned: mirror.ScannedMirrorDir,
  geminiRoot: bridge.ExternalGeminiRoot,
  warnings: string[]
): Promise<{ scanned: mirror.ScannedMirrorDir; excludedRels: string[] }> {
  if (scanned.status !== 'ok' || geminiRoot.status !== 'ok') {
    return { scanned, excludedRels: [] }
  }
  const [files, excludedRels]: [mirror.ScannedMirrorEntry[], string[]] = [[], []]
  for (const e of scanned.files) {
    if (await isExcludedCachedCopy(geminiRoot, e)) {
      warnings.push(`Excluded credential inode: ${e.realPath}`)
      excludedRels.push(e.relPath)
    } else {
      files.push(e)
    }
  }
  return excludedRels.length === 0
    ? { scanned, excludedRels }
    : {
        scanned: { ...scanned, files, rejected: new Set([...scanned.rejected, ...excludedRels]) },
        excludedRels
      }
}

async function detachOrVerifyLink(
  dir: string,
  rel: string,
  extCtx: mirror.ExternalBridgeContext,
  verifyHistory: boolean
) {
  const { target, existing } = await mirror.inspectTarget(dir, rel).catch(failInspect(rel))
  if (!existing?.isSymbolicLink()) {
    return
  }
  if (verifyHistory) {
    const c = await bridge.validateExternalTarget(extCtx.geminiRoot, target, 'dir')
    if (c.status !== 'ok' && !(await mirror.detachExternalLink(target, extCtx, rel, true))) {
      throw pathErr(`Unverifiable history link: ${target}`)
    }
    return
  }
  await mirror.detachExternalLink(target, extCtx, rel, true)
}

/** Reconciles a bridged file or history symlink, failing closed on history detachment errors. */
export async function syncBridgeLink(
  ctx: SetupLinkContext,
  rel: string,
  scanned: bridge.ValidatedExternalSource,
  isHistory: boolean,
  fn: (expected?: bridge.HistoryLinkOptions) => Promise<bridge.LinkSyncOutcome>
) {
  if (scanned.status === 'rejected' || scanned.status === 'error') {
    if (scanned.status === 'rejected' || isHistory) {
      await detachOrVerifyLink(ctx.dir, rel, ctx.extCtx, scanned.status === 'error').catch(
        ctx.failPathOrWarn
      )
    }
    return
  }
  const expected =
    scanned.status === 'ok'
      ? {
          expectedRealPath: scanned.realPath,
          expectedIdentity: { dev: scanned.info.dev, ino: scanned.info.ino }
        }
      : undefined
  const res = await fn(expected).catch((e: unknown) => {
    if (isHistory) {
      ctx.recordFatal(
        e instanceof paths.AntigravityProfilePathError
          ? e
          : pathErr(`Failed to sync history link ${rel}: ${bridge.errorMessage(e)}`, e)
      )
    } else {
      ctx.failPathOrWarn(e)
    }
    return null
  })
  if (res?.status === 'rejected') {
    ctx.warnings.push(res.reason)
  } else if (res?.status === 'error') {
    ctx.warn(res.error)
    if (isHistory) {
      await detachOrVerifyLink(ctx.dir, rel, ctx.extCtx, true).catch(ctx.failPathOrWarn)
    }
  }
}
