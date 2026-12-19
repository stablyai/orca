import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../shared/open-directory'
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
const failInspect = (rel: string) => (e: unknown) =>
  mirror.wrapPathError(true, `Failed to inspect ${rel}`, e)
const isNonDir = (i?: { isSymbolicLink(): boolean; isDirectory(): boolean }) =>
  Boolean(i && (i.isSymbolicLink() || !i.isDirectory()))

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

async function sameDirOnDisk(a: string, b: string): Promise<boolean> {
  try {
    const [rA, rB] = await Promise.all([fs.realpath(a), fs.realpath(b)])
    if (rA !== rB) {
      return false
    }
    const [sA, sB] = await Promise.all([fs.stat(a, { bigint: true }), fs.stat(b, { bigint: true })])
    const id = mirror.fileIdentity(sA)
    return sA.isDirectory() && sB.isDirectory() && id !== null && id === mirror.fileIdentity(sB)
  } catch {
    return false
  }
}

/** Rejects a reused external bridge scan whose home directory or platform does not match the caller. */
export async function assertExternalBridgeMatches(
  scan: { userHome: string; userGemini: string; platform: NodeJS.Platform },
  userHome: string,
  platform: NodeJS.Platform
): Promise<void> {
  if (scan.platform !== platform) {
    throw pathErr(`External bridge scan platform (${scan.platform}) does not match ${platform}`)
  }
  const [home, sHome] = [resolve(userHome), resolve(scan.userHome)]
  const [expGem, sGem] = [resolve(join(home, '.gemini')), resolve(scan.userGemini)]
  if (
    (sHome === home && sGem === expGem) ||
    (sGem === resolve(join(sHome, '.gemini')) && (await sameDirOnDisk(sHome, home)))
  ) {
    return
  }
  throw pathErr('External bridge scan userHome does not match target userHome')
}

/** Read-only pre-check for an existing profile so unreadable manifests avoid directory mutations. */
export async function precheckExistingProfile(u: string, acct: string, userHome: string) {
  const root = paths.antigravityProfilesRoot(u)
  const profileDir = paths.antigravityProfileDir(u, acct)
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
  if (isNonDir(pInfo) || isNonDir(await lstatIfPresent(appDataDir))) {
    throw pathErr(`Expected directory at ${isNonDir(pInfo) ? profileDir : appDataDir}`)
  }
  return { profileDir, appDataDir, loaded: await mirror.loadBridgeManifest(profileDir) }
}

async function assertCopyTreeNoLinks(
  rootDir: string,
  cap: { maxDepth: number; maxDirs: number; maxEntries: number },
  budget: { dirs: number; entries: number },
  depth = 0
): Promise<void> {
  if (depth > cap.maxDepth || budget.dirs >= cap.maxDirs) {
    throw pathErr(`Copy tree lockout verification cap exceeded at ${rootDir}`)
  }
  budget.dirs += 1
  const buf = Math.max(1, Math.min(32, cap.maxEntries - budget.entries + 1))
  const handle = await openDirectory(rootDir, { bufferSize: buf }).catch(failInspect(rootDir))
  try {
    for await (const entry of handle) {
      if (budget.entries >= cap.maxEntries) {
        throw pathErr(`Copy tree lockout entry cap exceeded at ${rootDir}`)
      }
      budget.entries += 1
      const child = join(rootDir, entry.name)
      const info = await fs.lstat(child)
      if (info.isSymbolicLink()) {
        throw pathErr(`Unsafe symlink in copy tree during manifest lockout: ${child}`)
      }
      if (info.isDirectory()) {
        await assertCopyTreeNoLinks(child, cap, budget, depth + 1)
      }
    }
  } catch (e) {
    failInspect(rootDir)(e)
  }
}

async function isUnsafeHistoryLink(dir: string, target: string, gr: bridge.ExternalGeminiRoot) {
  const [realProfile, c] = await Promise.all([
    fs.realpath(dir).catch(failInspect(dir)),
    bridge.validateExternalTarget(gr, target, 'dir')
  ])
  return c.status !== 'ok' || isDescendantOrEqualExact(c.realPath, realProfile)
}

/** Verifies read-only safety during manifest lockout without writing, chmodding, or detaching anything. */
export async function assertLockoutProfileSafe(
  dir: string,
  platform: NodeJS.Platform,
  geminiRoot: bridge.ExternalGeminiRoot,
  mirrors: ReadonlyMap<string, mirror.ScannedMirrorDir>,
  targets: { copies: readonly string[]; dirs: readonly string[]; history: readonly string[] },
  limits?: mirror.MirrorLimits
) {
  const noLink = async (rel: string, relRoot?: string) => {
    const res = await mirror.inspectTarget(dir, rel, relRoot).catch(failInspect(rel))
    if (res.existing?.isSymbolicLink()) {
      throw pathErr(`Unsafe symlink at copy destination during manifest lockout: ${res.target}`)
    }
    return res
  }
  for (const rel of targets.copies) {
    await noLink(rel)
  }
  if (platform === 'win32') {
    const cap = { ...mirror.DEFAULT_MIRROR_LIMITS, ...limits }
    const budget = { dirs: 0, entries: 0 }
    for (const root of targets.dirs) {
      const { target, existing } = await noLink(root)
      if (existing?.isDirectory()) {
        await assertCopyTreeNoLinks(target, cap, budget)
      }
      for (const f of mirrors.get(root)?.files ?? []) {
        await noLink(f.relPath, root)
      }
    }
  }
  for (const rel of targets.history) {
    const { target, existing } = await mirror.inspectTarget(dir, rel).catch(failInspect(rel))
    if (existing?.isSymbolicLink() && (await isUnsafeHistoryLink(dir, target, geminiRoot))) {
      throw pathErr(`Unsafe or unverifiable history link during manifest lockout: ${target}`)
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
  const [id, ex] = [mirror.fileIdentity(entry), geminiRoot.excludedInodes]
  if (id !== null && (ex.inodes.has(id) || ex.complete)) {
    return ex.inodes.has(id)
  }
  try {
    const live = await fs.lstat(entry.realPath, { bigint: true })
    const same =
      live.isFile() && !live.isSymbolicLink() && live.dev === entry.dev && live.ino === entry.ino
    return !same || bridge.hasExcludedCredentialInode(geminiRoot, live)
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
  if (excludedRels.length === 0) {
    return { scanned, excludedRels }
  }
  const rejected = new Set([...scanned.rejected, ...excludedRels])
  return { scanned: { ...scanned, files, rejected }, excludedRels }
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
  if (!verifyHistory) {
    await mirror.detachExternalLink(target, extCtx, rel, true)
    return
  }
  const unsafe = await isUnsafeHistoryLink(dir, target, extCtx.geminiRoot)
  if (unsafe && !(await mirror.detachExternalLink(target, extCtx, rel, true))) {
    throw pathErr(`Unverifiable history link: ${target}`)
  }
}

async function verifyRejectedHistoryDest(ctx: SetupLinkContext, rel: string, detached: boolean) {
  try {
    const { target, existing } = await mirror.inspectTarget(ctx.dir, rel).catch(failInspect(rel))
    if (
      existing?.isSymbolicLink() &&
      (detached || (await isUnsafeHistoryLink(ctx.dir, target, ctx.extCtx.geminiRoot)))
    ) {
      throw pathErr(`Unsafe history link: ${target}`)
    }
  } catch (e) {
    ctx.failPathOrWarn(e)
    throw e
  }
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
      const verify = scanned.status === 'error' || isHistory
      await detachOrVerifyLink(ctx.dir, rel, ctx.extCtx, verify).catch(ctx.failPathOrWarn)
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
    const err =
      !isHistory || e instanceof paths.AntigravityProfilePathError
        ? e
        : pathErr(`Failed to sync history link ${rel}: ${bridge.errorMessage(e)}`, e)
    ;(isHistory ? ctx.recordFatal : ctx.failPathOrWarn)(err)
    return null
  })
  if (res?.status === 'rejected') {
    ctx.warnings.push(res.reason)
  } else if (res?.status === 'error') {
    ctx.warn(res.error)
    if (isHistory) {
      await detachOrVerifyLink(ctx.dir, rel, ctx.extCtx, true).catch(ctx.failPathOrWarn)
    }
    return
  }
  if (isHistory && res && res.status !== 'linked') {
    await verifyRejectedHistoryDest(ctx, rel, res.status === 'rejected' && res.detached)
  }
}
