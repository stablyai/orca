import * as fs from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

export { isExcludedAntigravityProfileName } from './antigravity-profile-bridge'
export * from './antigravity-profile-credentials'

const { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: APP, ensureAntigravityProfileDir: ensureDir } = paths
const HOOKS_REL = 'config/hooks.json'
const INST_ID_REL = `${APP}/installation_id`
const ABSENT: bridge.ValidatedExternalSource = { status: 'absent' }
const profileSetupLocks = new Map<string, Promise<unknown>>()

export const ANTIGRAVITY_BRIDGED_DIRS = [
  'config/rules',
  'config/skills',
  'skills',
  `${APP}/skills`
] as const
export const ANTIGRAVITY_BRIDGED_FILES = [
  'GEMINI.md',
  'AGENTS.md',
  'config/skills.json',
  'config/mcp_config.json',
  'config/config.json',
  HOOKS_REL,
  `${APP}/mcp_oauth_tokens.json`,
  `${APP}/settings.json`
] as const
export const ANTIGRAVITY_HISTORY_DIRS = [`${APP}/conversations`, `${APP}/brain`] as const
export type PreparedExternalBridge = {
  userGemini: string
  geminiRoot: bridge.ExternalGeminiRoot
  platform: NodeJS.Platform
  warnings: string[]
  links: Map<string, bridge.ValidatedExternalSource>
  mirrors: Map<string, mirror.ScannedMirrorDir>
  copies: Map<string, bridge.BoundedReadOutcome>
  mirrorBudget: mirror.MirrorBudget
}
const isCopiedFile = (rel: string, platform: NodeJS.Platform) =>
  platform === 'win32' || rel === HOOKS_REL
const isCaseFolded = (p: NodeJS.Platform) =>
  p === 'win32' || p === 'darwin' || process.platform === 'win32' || process.platform === 'darwin'

async function canonicalLockPath(targetPath: string): Promise<string> {
  const absolute = resolve(targetPath)
  let cursor = absolute
  while (true) {
    try {
      const real = await fs.realpath(cursor)
      return cursor === absolute ? real : join(real, relative(cursor, absolute))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return absolute
      }
    }
    const parent = dirname(cursor)
    if (parent === cursor) {
      return absolute
    }
    cursor = parent
  }
}

async function withCanonicalProfileLock<T>(
  userDataDir: string,
  accountId: string,
  platform: NodeJS.Platform,
  fn: () => Promise<T>
): Promise<T> {
  const canonical = await canonicalLockPath(paths.antigravityProfileDir(userDataDir, accountId))
  const key = isCaseFolded(platform) ? canonical.toLowerCase() : canonical
  const next = (profileSetupLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn)
  profileSetupLocks.set(key, next)
  const release = () => {
    if (profileSetupLocks.get(key) === next) {
      profileSetupLocks.delete(key)
    }
  }
  next.then(release, release)
  return next
}

/** Scans external `~/.gemini` once so profile setup and O(N) vault migration reuse validated inputs. */
export async function scanExternalAntigravityBridgeSources(
  userHome: string,
  platform: NodeJS.Platform = process.platform,
  limits?: mirror.MirrorLimits
): Promise<PreparedExternalBridge> {
  const userGemini = join(userHome, '.gemini')
  const geminiRoot = await bridge.resolveExternalGeminiRoot(userGemini)
  const warnings = geminiRoot.status === 'error' ? [bridge.errorMessage(geminiRoot.error)] : []
  const mirrorBudget = { files: 0, bytes: 0, visitedDirs: 0, visitedEntries: 0, exhausted: false }
  const links = new Map<string, bridge.ValidatedExternalSource>()
  const mirrors = new Map<string, mirror.ScannedMirrorDir>()
  const copies = new Map<string, bridge.BoundedReadOutcome>()
  const srcOf = (rel: string) => bridge.joinRel(userGemini, rel)
  const record = <T extends bridge.ValidatedExternalSource | bridge.BoundedReadOutcome>(
    map: Map<string, T>,
    rel: string,
    res: T
  ) => {
    map.set(rel, res)
    if (res.status === 'rejected' || res.status === 'inconsistent') {
      warnings.push(res.reason)
    } else if (res.status === 'error' && geminiRoot.status === 'ok') {
      warnings.push(bridge.errorMessage(res.error))
    }
  }
  const dirMode = platform === 'win32' ? 'copy' : 'link'
  for (const rel of ANTIGRAVITY_BRIDGED_DIRS) {
    const scanned = await mirror.scanMirrorDirBounded(
      { geminiRoot, budget: mirrorBudget, platform, limits },
      rel,
      srcOf(rel),
      dirMode
    )
    mirrors.set(rel, scanned)
    warnings.push(...scanned.warnings)
  }
  for (const rel of [...ANTIGRAVITY_BRIDGED_FILES, INST_ID_REL]) {
    if (rel === INST_ID_REL || isCopiedFile(rel, platform)) {
      record(copies, rel, await bridge.readExternalSourceFile(geminiRoot, srcOf(rel)))
    } else {
      record(links, rel, await bridge.validateExternalSource(geminiRoot, srcOf(rel), 'file'))
    }
  }
  for (const rel of ANTIGRAVITY_HISTORY_DIRS) {
    record(links, rel, await bridge.validateExternalSource(geminiRoot, srcOf(rel), 'dir'))
  }
  return { userGemini, geminiRoot, platform, warnings, links, mirrors, copies, mirrorBudget }
}

/** Prepares an isolated Antigravity profile serialized in-process per canonical path without mutating `~/.gemini`. */
export async function prepareAntigravityProfile(input: {
  userDataDir: string
  accountId: string
  userHome: string
  platform?: NodeJS.Platform
  externalBridge?: PreparedExternalBridge
  mirrorLimits?: mirror.MirrorLimits
}) {
  const { userDataDir, accountId, userHome } = input
  const platform = input.platform ?? input.externalBridge?.platform ?? process.platform

  return withCanonicalProfileLock(userDataDir, accountId, platform, async () => {
    const scan =
      input.externalBridge ??
      (await scanExternalAntigravityBridgeSources(userHome, platform, input.mirrorLimits))
    const warnings = [...scan.warnings]
    const warn = (e: unknown) => void warnings.push(bridge.errorMessage(e))
    let fatalError: paths.AntigravityProfilePathError | null = null
    const failPathOrWarn = (e: unknown) => {
      if (e instanceof paths.AntigravityProfilePathError) {
        fatalError ??= e
      }
      warn(e)
    }
    const { profileDir: dir, appDataDir } = await ensureDir(userDataDir, accountId, { userHome })
    const loaded = await mirror.loadBridgeManifest(dir)
    if (!loaded.writable) {
      warnings.push(loaded.reason)
      return { profileDir: dir, appDataDir, warnings, mirrorBudget: scan.mirrorBudget }
    }
    const geminiRoot: bridge.ExternalGeminiRoot =
      input.externalBridge && scan.geminiRoot.status === 'ok'
        ? {
            ...scan.geminiRoot,
            excludedInodes: await bridge.collectExcludedCredentialInodes(scan.geminiRoot.realPath)
          }
        : scan.geminiRoot
    const extCtx = { userGemini: scan.userGemini, geminiRoot, platform }
    const srcOf = (rel: string) => bridge.joinRel(scan.userGemini, rel)
    const dstOf = (rel: string) => bridge.joinRel(dir, rel)
    const { manifest } = loaded
    const before = JSON.stringify(manifest)
    const persistManifest = async () => {
      if (JSON.stringify(manifest) !== before) {
        await mirror.saveBridgeManifest(dir, manifest)
      }
    }
    const syncLink = async (
      rel: string,
      fn: (expected?: bridge.HistoryLinkOptions) => Promise<bridge.LinkSyncOutcome>
    ) => {
      const scannedLink = scan.links.get(rel) ?? ABSENT
      if (scannedLink.status === 'error') {
        return
      }
      if (scannedLink.status === 'rejected') {
        await (async () => {
          const { target, existing } = await mirror.inspectTarget(dir, rel)
          if (existing?.isSymbolicLink()) {
            await mirror.detachExternalLink(target, extCtx, rel, false)
          }
        })().catch(failPathOrWarn)
        return
      }
      const expected =
        scannedLink.status === 'ok'
          ? {
              expectedRealPath: scannedLink.realPath,
              expectedIdentity: { dev: scannedLink.info.dev, ino: scannedLink.info.ino }
            }
          : undefined
      const res = await fn(expected).catch((e: unknown) => (failPathOrWarn(e), null))
      if (res?.status === 'rejected') {
        warnings.push(res.reason)
      } else if (res?.status === 'error') {
        warn(res.error)
      }
    }

    try {
      for (const rel of ANTIGRAVITY_BRIDGED_DIRS) {
        const scanned = scan.mirrors.get(rel)
        if (scanned) {
          await (
            platform === 'win32'
              ? mirror.applyScannedMirrorDir(dir, rel, scanned, manifest, extCtx, warnings)
              : mirror.applyScannedPosixLinkDir(dir, rel, scanned, manifest, extCtx, warnings)
          ).catch(failPathOrWarn)
        }
      }
      const copyOpts = { extCtx, budget: mirror.createManifestSizeBudget(manifest) }
      const isExcludedInode = (read: Extract<bridge.BoundedReadOutcome, { status: 'ok' }>) => {
        const id = geminiRoot.status === 'ok' ? mirror.fileIdentity(read) : null
        return id !== null && geminiRoot.status === 'ok' && geminiRoot.excludedInodes.inodes.has(id)
      }
      const applyCopy = async (
        rel: string,
        read: bridge.BoundedReadOutcome | undefined,
        mode: number,
        removeIfAbsent: boolean
      ) => {
        if (read?.status === 'ok' && isExcludedInode(read)) {
          warnings.push(`Excluded credential inode: ${read.realPath}`)
          await mirror.sanitizeCopyDestination(dir, rel, manifest, copyOpts).catch(failPathOrWarn)
          return
        }
        const op =
          read?.status === 'ok'
            ? mirror.writeManagedCopy(dir, rel, read.bytes, mode, manifest, copyOpts)
            : removeIfAbsent && read?.status === 'absent'
              ? mirror.removeOwnedCopyIfUnmodified(dir, rel, manifest, copyOpts)
              : mirror.sanitizeCopyDestination(dir, rel, manifest, copyOpts)
        await op.catch(failPathOrWarn)
      }
      for (const rel of ANTIGRAVITY_BRIDGED_FILES) {
        if (isCopiedFile(rel, platform)) {
          const mode = rel === HOOKS_REL ? (platform === 'win32' ? 0o444 : 0o400) : 0o600
          await applyCopy(rel, scan.copies.get(rel), mode, true)
        } else {
          await syncLink(rel, (expected) =>
            bridge.ensurePosixFileLink({
              profileDir: dir,
              targetPath: dstOf(rel),
              sourcePath: srcOf(rel),
              geminiRoot,
              platform,
              ...expected
            })
          )
        }
      }
      const instMode = platform === 'win32' ? 0o600 : 0o400
      await applyCopy(INST_ID_REL, scan.copies.get(INST_ID_REL), instMode, false)

      const histCtx = {
        dir,
        realProfile: await fs.realpath(dir),
        platform,
        geminiRoot
      }
      for (const rel of ANTIGRAVITY_HISTORY_DIRS) {
        await syncLink(rel, (expected) =>
          bridge.ensureHistoryDirLink(histCtx, dstOf(rel), srcOf(rel), expected)
        )
      }
      if (fatalError) {
        throw fatalError
      }
    } catch (e) {
      await persistManifest().catch(() => undefined)
      throw e
    }
    await persistManifest()
    return { profileDir: dir, appDataDir, warnings, mirrorBudget: scan.mirrorBudget }
  })
}
