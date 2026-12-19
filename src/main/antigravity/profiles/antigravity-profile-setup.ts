import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

export { isExcludedAntigravityProfileName } from './antigravity-profile-bridge'
export * from './antigravity-profile-credentials'

const { ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME: APP, ensureAntigravityProfileDir: ensureDir } = paths
const HOOKS_REL = 'config/hooks.json'
const INST_ID_REL = `${APP}/installation_id`
const ABSENT: bridge.ValidatedExternalSource = { status: 'absent' }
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
  platform: NodeJS.Platform
  warnings: string[]
  links: Map<string, bridge.ValidatedExternalSource>
  mirrors: Map<string, mirror.ScannedMirrorDir>
  copies: Map<string, bridge.BoundedReadOutcome>
  mirrorBudget: mirror.MirrorBudget
}
const isCopiedFile = (rel: string, platform: NodeJS.Platform) =>
  platform === 'win32' || rel === HOOKS_REL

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
  const mirrorCtx = { geminiRoot, budget: mirrorBudget, platform, limits }

  const record = <T extends bridge.ValidatedExternalSource | bridge.BoundedReadOutcome>(
    map: Map<string, T>,
    rel: string,
    res: T
  ) => {
    map.set(rel, res)
    if (res.status === 'rejected') {
      warnings.push(res.reason)
    } else if (res.status === 'error' && geminiRoot.status === 'ok') {
      warnings.push(bridge.errorMessage(res.error))
    }
  }
  const scanLink = async (rel: string, kind: 'file' | 'dir') =>
    record(links, rel, await bridge.validateExternalSource(geminiRoot, srcOf(rel), kind))
  const dirMode = platform === 'win32' ? 'copy' : 'link'
  for (const rel of ANTIGRAVITY_BRIDGED_DIRS) {
    const scanned = await mirror.scanMirrorDirBounded(mirrorCtx, rel, srcOf(rel), dirMode)
    mirrors.set(rel, scanned)
    warnings.push(...scanned.warnings)
  }
  for (const rel of [...ANTIGRAVITY_BRIDGED_FILES, INST_ID_REL]) {
    if (rel === INST_ID_REL || isCopiedFile(rel, platform)) {
      record(copies, rel, await bridge.readValidatedExternalFile(geminiRoot, srcOf(rel)))
    } else {
      await scanLink(rel, 'file')
    }
  }
  for (const rel of ANTIGRAVITY_HISTORY_DIRS) {
    await scanLink(rel, 'dir')
  }
  return { userGemini, platform, warnings, links, mirrors, copies, mirrorBudget }
}

/** Prepares an isolated Antigravity profile without mutating external `~/.gemini`. */
export async function prepareAntigravityProfile(input: {
  userDataDir: string
  accountId: string
  userHome: string
  platform?: NodeJS.Platform
  externalBridge?: PreparedExternalBridge
  mirrorLimits?: mirror.MirrorLimits
}) {
  const { userDataDir, accountId, userHome, platform = process.platform } = input
  const scan =
    input.externalBridge ??
    (await scanExternalAntigravityBridgeSources(userHome, platform, input.mirrorLimits))
  const warnings = [...scan.warnings]
  const warn = (e: unknown) => warnings.push(bridge.errorMessage(e))
  const { profileDir: dir, appDataDir } = await ensureDir(userDataDir, accountId, { userHome })
  const srcOf = (rel: string) => bridge.joinRel(scan.userGemini, rel)
  const dstOf = (rel: string) => bridge.joinRel(dir, rel)
  const linkOf = (rel: string) => scan.links.get(rel) ?? ABSENT
  const manifest = await mirror.loadBridgeManifest(dir)
  const before = JSON.stringify(manifest)
  const writeCopy = (rel: string, bytes: Buffer, mode: number) =>
    mirror.writeManagedCopy(dir, rel, bytes, mode, manifest).catch(warn)

  for (const rel of ANTIGRAVITY_BRIDGED_DIRS) {
    const scanned = scan.mirrors.get(rel)
    if (scanned) {
      await (
        platform === 'win32'
          ? mirror.applyScannedMirrorDir(dir, rel, scanned, manifest)
          : mirror.applyScannedPosixLinkDir(dir, rel, scanned, manifest, scan.userGemini, platform)
      ).catch(warn)
    }
  }
  for (const rel of ANTIGRAVITY_BRIDGED_FILES) {
    if (isCopiedFile(rel, platform)) {
      const read = scan.copies.get(rel)
      const mode = rel === HOOKS_REL && platform !== 'win32' ? 0o400 : 0o600
      if (read?.status === 'ok') {
        await writeCopy(rel, read.bytes, mode)
      } else if (read?.status === 'absent') {
        await mirror.removeOwnedCopyIfUnmodified(dir, rel, manifest).catch(warn)
      }
    } else {
      await bridge
        .syncValidatedPosixFileLink(dir, dstOf(rel), srcOf(rel), linkOf(rel), platform)
        .catch(warn)
    }
  }
  const inst = scan.copies.get(INST_ID_REL)
  if (inst?.status === 'ok') {
    await writeCopy(INST_ID_REL, inst.bytes, platform === 'win32' ? 0o600 : 0o400)
  }
  if (JSON.stringify(manifest) !== before) {
    await mirror.saveBridgeManifest(dir, manifest).catch(warn)
  }
  const histCtx = { dir, realProfile: await fs.realpath(dir), platform }
  for (const rel of ANTIGRAVITY_HISTORY_DIRS) {
    await bridge.linkExistingHistoryDir(histCtx, dstOf(rel), srcOf(rel), linkOf(rel)).catch(warn)
  }
  return { profileDir: dir, appDataDir, warnings, mirrorBudget: scan.mirrorBudget }
}
