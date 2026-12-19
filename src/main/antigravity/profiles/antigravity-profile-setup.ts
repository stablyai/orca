import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'
import * as guard from './antigravity-profile-setup-guard'
import * as rollback from './antigravity-profile-setup-rollback'

export { isExcludedAntigravityProfileName } from './antigravity-profile-bridge'
export * from './antigravity-profile-credentials'

const { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: APP, ensureAntigravityProfileDir: ensureDir } = paths
const [HOOKS_REL, INST_ID_REL] = ['config/hooks.json', `${APP}/installation_id`]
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
  `${APP}/settings.json`
] as const
export const ANTIGRAVITY_HISTORY_DIRS = [`${APP}/conversations`, `${APP}/brain`] as const
export type PreparedExternalBridge = {
  userHome: string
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
  platform === 'win32' || rel === HOOKS_REL || rel === 'config/config.json'

async function withCanonicalProfileLock<T>(
  userDataDir: string,
  accountId: string,
  platform: NodeJS.Platform,
  fn: () => Promise<T>
): Promise<T> {
  const key = await guard.resolveProfileQueueKey(userDataDir, accountId, platform)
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
  const resolvedHome = resolve(userHome)
  const userGemini = join(resolvedHome, '.gemini')
  const geminiRoot = await bridge.resolveExternalGeminiRoot(userGemini)
  const warnings = geminiRoot.status === 'error' ? [bridge.errorMessage(geminiRoot.error)] : []
  const mirrorBudget = { files: 0, bytes: 0, visitedDirs: 0, visitedEntries: 0, exhausted: false }
  const [links, mirrors, copies] = [
    new Map<string, bridge.ValidatedExternalSource>(),
    new Map<string, mirror.ScannedMirrorDir>(),
    new Map<string, bridge.BoundedReadOutcome>()
  ]
  const srcOf = (rel: string) => bridge.joinRel(userGemini, rel)
  const record = <T extends bridge.ValidatedExternalSource | bridge.BoundedReadOutcome>(
    map: Map<string, T>,
    rel: string,
    res: T
  ) => {
    map.set(rel, res)
    if (res.status === 'rejected' || res.status === 'inconsistent') {
      warnings.push(res.reason)
    } else if (res.status === 'oversize') {
      warnings.push(`Skipped oversize bridge file: ${rel}`)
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
  return {
    userHome: resolvedHome,
    userGemini,
    geminiRoot,
    platform,
    warnings,
    links,
    mirrors,
    copies,
    mirrorBudget
  }
}

/** Prepares an isolated Antigravity profile serialized in-process per canonical path without mutating `~/.gemini`. */
export async function prepareAntigravityProfile(input: {
  userDataDir: string
  accountId: string
  userHome: string
  platform?: NodeJS.Platform
  externalBridge?: PreparedExternalBridge
  mirrorLimits?: mirror.MirrorLimits
  maxRollbackBytes?: number
}) {
  const { userDataDir, accountId, userHome } = input
  const platform = input.platform ?? process.platform
  if (input.externalBridge) {
    await guard.assertExternalBridgeMatches(input.externalBridge, userHome, platform)
  }

  return withCanonicalProfileLock(userDataDir, accountId, platform, async () => {
    const scan =
      input.externalBridge ??
      (await scanExternalAntigravityBridgeSources(userHome, platform, input.mirrorLimits))
    const warnings = [...scan.warnings]
    const warn = (e: unknown) => void warnings.push(bridge.errorMessage(e))
    let fatalError: unknown = null
    const recordFatal = (e: unknown) => {
      fatalError ??= e
      warn(e)
    }
    const failPathOrWarn = (e: unknown) => {
      if (e instanceof paths.AntigravityProfilePathError) {
        fatalError ??= e
      }
      warn(e)
    }
    const geminiRoot: bridge.ExternalGeminiRoot =
      input.externalBridge && scan.geminiRoot.status === 'ok'
        ? {
            ...scan.geminiRoot,
            excludedInodes: await bridge.collectExcludedCredentialInodes(scan.geminiRoot.realPath)
          }
        : scan.geminiRoot

    const pre = await guard.precheckExistingProfile(userDataDir, accountId, userHome)
    let { profileDir: dir, appDataDir, loaded } = pre
    if (!loaded) {
      const ensured = await ensureDir(userDataDir, accountId, { userHome })
      ;[dir, appDataDir, loaded] = [
        ensured.profileDir,
        ensured.appDataDir,
        await mirror.loadBridgeManifest(ensured.profileDir)
      ]
    }
    if (!loaded.writable) {
      await guard.assertLockoutProfileSafe(
        dir,
        platform,
        geminiRoot,
        scan.mirrors,
        {
          copies: [
            ...ANTIGRAVITY_BRIDGED_FILES.filter((rel) => isCopiedFile(rel, platform)),
            INST_ID_REL
          ],
          dirs: ANTIGRAVITY_BRIDGED_DIRS,
          history: ANTIGRAVITY_HISTORY_DIRS
        },
        input.mirrorLimits
      )
      warnings.push(loaded.reason)
      return { profileDir: dir, appDataDir, warnings, mirrorBudget: scan.mirrorBudget }
    }
    if (pre.loaded) {
      await ensureDir(userDataDir, accountId, { userHome })
    }

    const extCtx = { userGemini: scan.userGemini, geminiRoot, platform }
    const [srcOf, dstOf] = [
      (rel: string) => bridge.joinRel(scan.userGemini, rel),
      (rel: string) => bridge.joinRel(dir, rel)
    ]
    const { manifest } = loaded
    const [initialManifest, beforeJson] = [{ ...manifest }, JSON.stringify(manifest)]
    const writtenCopies: rollback.WrittenCopyRecord[] = []
    const rbCap = input.maxRollbackBytes ?? input.mirrorLimits?.maxBytes
    const copyCtx: rollback.CopyPassContext = {
      dir,
      manifest,
      initialManifest,
      extCtx,
      copyOpts: { extCtx },
      warnings,
      writtenCopies,
      rollbackBytes: 0,
      maxRollbackBytes: rbCap === undefined ? undefined : Math.max(0, rbCap),
      warn,
      recordFatal,
      failPathOrWarn
    }
    const saveManifest = (primaryError?: unknown) =>
      rollback.saveManifestOrRollback(dir, manifest, beforeJson, writtenCopies, primaryError, {
        initialManifest,
        extCtx,
        dirRoots: ANTIGRAVITY_BRIDGED_DIRS
      })
    const syncLink = (
      rel: string,
      isHistory: boolean,
      fn: (expected?: bridge.HistoryLinkOptions) => Promise<bridge.LinkSyncOutcome>
    ) => guard.syncBridgeLink(copyCtx, rel, scan.links.get(rel) ?? ABSENT, isHistory, fn)

    try {
      for (const rel of ANTIGRAVITY_BRIDGED_DIRS) {
        const scanned = scan.mirrors.get(rel)
        if (!scanned) {
          continue
        }
        await (platform === 'win32'
          ? rollback.applyWindowsMirrorDir(copyCtx, rel, scanned, Boolean(input.externalBridge))
          : mirror
              .applyScannedPosixLinkDir(dir, rel, scanned, manifest, extCtx, warnings)
              .catch(failPathOrWarn))
      }
      copyCtx.copyOpts.budget = mirror.createManifestSizeBudget(manifest)
      for (const rel of ANTIGRAVITY_BRIDGED_FILES) {
        if (isCopiedFile(rel, platform)) {
          const mode = rel === HOOKS_REL ? (platform === 'win32' ? 0o444 : 0o400) : 0o600
          await rollback.applyManagedCopyFile(copyCtx, rel, scan.copies.get(rel), mode)
        } else {
          await syncLink(rel, false, (expected) =>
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
      await rollback.applySeedOnceFile(
        copyCtx,
        INST_ID_REL,
        scan.copies.get(INST_ID_REL),
        platform === 'win32' ? 0o600 : 0o400
      )
      const histCtx = { dir, realProfile: await fs.realpath(dir), platform, geminiRoot }
      for (const rel of ANTIGRAVITY_HISTORY_DIRS) {
        await syncLink(rel, true, (expected) =>
          bridge.ensureHistoryDirLink(histCtx, dstOf(rel), srcOf(rel), expected)
        )
      }
      if (fatalError !== null) {
        throw fatalError
      }
    } catch (e) {
      await saveManifest(e)
      throw e
    }
    await saveManifest()
    return { profileDir: dir, appDataDir, warnings, mirrorBudget: scan.mirrorBudget }
  })
}
