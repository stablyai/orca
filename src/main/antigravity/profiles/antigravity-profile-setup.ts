import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { linkAntigravityFolder } from '../antigravity-chat-user-skills'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import {
  isExcludedAntigravityProfileName,
  joinRel,
  linkExistingHistoryDir,
  readValidatedExternalFile,
  syncValidatedPosixFileLink,
  validateExternalSource,
  type BoundedReadOutcome,
  type ValidatedExternalSource
} from './antigravity-profile-bridge'
import {
  applyScannedMirrorDir,
  loadBridgeManifest,
  removeOwnedCopyIfUnmodified,
  saveBridgeManifest,
  scanMirrorDirBounded,
  writeManagedCopy,
  type MirrorBudget,
  type MirrorLimits,
  type ScannedMirrorDir
} from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

export { isExcludedAntigravityProfileName }

const APP = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
const HOOKS_REL_PATH = 'config/hooks.json'
const INSTALLATION_ID_REL_PATH = `${APP}/installation_id`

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
  HOOKS_REL_PATH,
  `${APP}/mcp_oauth_tokens.json`,
  `${APP}/settings.json`
] as const
export const ANTIGRAVITY_HISTORY_DIRS = [`${APP}/conversations`, `${APP}/brain`] as const

export type PreparedExternalBridge = {
  userGemini: string
  platform: NodeJS.Platform
  warnings: string[]
  dirs: Map<string, ValidatedExternalSource>
  mirrorDirs: Map<string, ScannedMirrorDir>
  posixFiles: Map<string, ValidatedExternalSource>
  copiedFiles: Map<string, BoundedReadOutcome>
  installationId: BoundedReadOutcome
  historyDirs: Map<string, ValidatedExternalSource>
  mirrorBudget: MirrorBudget
}

const isCopiedFile = (relPath: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' || relPath === HOOKS_REL_PATH

const warnOutcome = (
  outcome: ValidatedExternalSource | BoundedReadOutcome,
  warn: (msg: string) => void
): void => {
  if (outcome.status === 'rejected') {
    warn(outcome.reason)
  } else if (outcome.status === 'error') {
    warn(outcome.error instanceof Error ? outcome.error.message : String(outcome.error))
  }
}

/** Scans external `~/.gemini` once so profile setup and O(N) vault migration reuse validated inputs. */
export async function scanExternalAntigravityBridgeSources(
  userHome: string,
  platform: NodeJS.Platform = process.platform,
  mirrorLimits?: MirrorLimits
): Promise<PreparedExternalBridge> {
  const userGemini = join(userHome, '.gemini')
  const realGemini = await fs.realpath(userGemini).catch(() => null)
  const warnings: string[] = []
  const warn = (msg: string) => warnings.push(msg)
  const mirrorBudget: MirrorBudget = {
    files: 0,
    bytes: 0,
    visitedDirs: 0,
    visitedEntries: 0,
    exhausted: false
  }
  const dirs = new Map<string, ValidatedExternalSource>()
  const mirrorDirs = new Map<string, ScannedMirrorDir>()
  for (const relPath of ANTIGRAVITY_BRIDGED_DIRS) {
    const src = joinRel(userGemini, relPath)
    if (platform === 'win32') {
      const scanned = await scanMirrorDirBounded(
        realGemini,
        relPath,
        src,
        mirrorBudget,
        platform,
        mirrorLimits
      )
      mirrorDirs.set(relPath, scanned)
      warnings.push(...scanned.warnings)
    } else {
      const checked = await validateExternalSource(realGemini, src, 'dir')
      dirs.set(relPath, checked)
      warnOutcome(checked, warn)
    }
  }
  const posixFiles = new Map<string, ValidatedExternalSource>()
  const copiedFiles = new Map<string, BoundedReadOutcome>()
  for (const relPath of ANTIGRAVITY_BRIDGED_FILES) {
    const src = joinRel(userGemini, relPath)
    if (isCopiedFile(relPath, platform)) {
      const read = await readValidatedExternalFile(realGemini, src)
      copiedFiles.set(relPath, read)
      warnOutcome(read, warn)
    } else {
      const checked = await validateExternalSource(realGemini, src, 'file')
      posixFiles.set(relPath, checked)
      warnOutcome(checked, warn)
    }
  }
  const installationId = await readValidatedExternalFile(
    realGemini,
    joinRel(userGemini, INSTALLATION_ID_REL_PATH)
  )
  warnOutcome(installationId, warn)
  const historyDirs = new Map<string, ValidatedExternalSource>()
  for (const relPath of ANTIGRAVITY_HISTORY_DIRS) {
    const checked = await validateExternalSource(realGemini, joinRel(userGemini, relPath), 'dir')
    historyDirs.set(relPath, checked)
    warnOutcome(checked, warn)
  }
  return {
    userGemini,
    platform,
    warnings,
    dirs,
    mirrorDirs,
    posixFiles,
    copiedFiles,
    installationId,
    historyDirs,
    mirrorBudget
  }
}

/** Prepares an isolated Antigravity profile without mutating external `~/.gemini`. */
export async function prepareAntigravityProfile(input: {
  userDataDir: string
  accountId: string
  userHome: string
  platform?: NodeJS.Platform
  externalBridge?: PreparedExternalBridge
  mirrorLimits?: MirrorLimits
}) {
  const { userDataDir, accountId, userHome, platform = process.platform } = input
  const bridge =
    input.externalBridge ??
    (await scanExternalAntigravityBridgeSources(userHome, platform, input.mirrorLimits))
  const warnings = [...bridge.warnings]
  const warn = (e: unknown) => warnings.push(e instanceof Error ? e.message : String(e))
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    userDataDir,
    accountId,
    { userHome }
  )
  const manifest = await loadBridgeManifest(profileDir)
  const manifestBefore = JSON.stringify(manifest)

  for (const relPath of ANTIGRAVITY_BRIDGED_DIRS) {
    const [src, dst] = [joinRel(bridge.userGemini, relPath), joinRel(profileDir, relPath)]
    if (platform === 'win32') {
      const scanned = bridge.mirrorDirs.get(relPath)
      if (scanned) {
        await applyScannedMirrorDir(profileDir, relPath, scanned, manifest).catch(warn)
      }
      continue
    }
    const checked = bridge.dirs.get(relPath)
    await paths
      .assertContainedNonSymlinkPath(profileDir, dirname(dst))
      .then(async () => {
        if (checked?.status === 'ok') {
          await linkAntigravityFolder(dst, src, platform)
        } else if (
          (checked?.status === 'absent' || checked?.status === 'rejected') &&
          (await lstatIfPresent(dst))?.isSymbolicLink()
        ) {
          await fs.unlink(dst)
        }
      })
      .catch(warn)
  }

  for (const relPath of ANTIGRAVITY_BRIDGED_FILES) {
    if (isCopiedFile(relPath, platform)) {
      const read = bridge.copiedFiles.get(relPath)
      const mode = relPath === HOOKS_REL_PATH && platform !== 'win32' ? 0o400 : 0o600
      if (read?.status === 'ok') {
        await writeManagedCopy(profileDir, relPath, read.bytes, mode, manifest).catch(warn)
      } else if (read?.status === 'absent') {
        await removeOwnedCopyIfUnmodified(profileDir, relPath, manifest).catch(warn)
      }
    } else {
      await syncValidatedPosixFileLink(
        profileDir,
        joinRel(profileDir, relPath),
        joinRel(bridge.userGemini, relPath),
        bridge.posixFiles.get(relPath) ?? { status: 'absent' }
      ).catch(warn)
    }
  }

  if (bridge.installationId.status === 'ok') {
    await writeManagedCopy(
      profileDir,
      INSTALLATION_ID_REL_PATH,
      bridge.installationId.bytes,
      platform === 'win32' ? 0o600 : 0o400,
      manifest
    ).catch(warn)
  }
  if (JSON.stringify(manifest) !== manifestBefore) {
    await saveBridgeManifest(profileDir, manifest).catch(warn)
  }

  const realProfile = await fs.realpath(profileDir)
  for (const relPath of ANTIGRAVITY_HISTORY_DIRS) {
    await linkExistingHistoryDir({
      profileDir,
      realProfile,
      sourceLink: joinRel(profileDir, relPath),
      externalDest: joinRel(bridge.userGemini, relPath),
      validatedDest: bridge.historyDirs.get(relPath) ?? { status: 'absent' },
      platform
    }).catch(warn)
  }
  return { profileDir, appDataDir, warnings, mirrorBudget: bridge.mirrorBudget }
}

const assertRegularOrAbsent = async (filePath: string) => {
  const entry = await lstatIfPresent(filePath)
  if (entry && (entry.isSymbolicLink() || !entry.isFile())) {
    throw new paths.AntigravityProfilePathError(
      `Refusing non-regular credential target: ${filePath}`
    )
  }
}

/** Completes an interrupted unified seed by writing the missing marker without overwriting the token. */
export async function completeManagedProfileUnifiedFlag(input: {
  userDataDir: string
  accountId: string
  userHome?: string
}) {
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    input.userDataDir,
    input.accountId,
    { userHome: input.userHome }
  )
  const [legacyPath, unifiedPath, flagPath] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) =>
    join(appDataDir, n)
  )
  await Promise.all([legacyPath, unifiedPath, flagPath].map(assertRegularOrAbsent))
  await writeCredentialFileAtomic(flagPath, Buffer.alloc(0), undefined, true)
  await fs.rm(legacyPath, { force: true })
  return { profileDir, appDataDir, slot: 'unified' as const, tokenPath: unifiedPath }
}

/** Atomically seeds one managed profile's private credential slot and clears stale sibling files. */
export async function seedManagedProfileCredential(input: {
  userDataDir: string
  accountId: string
  credentials: string
  userHome?: string
}) {
  const slot = slots.antigravityCredentialSlotOf(
    parseAntigravityNativeCredential(input.credentials)
  )
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    input.userDataDir,
    input.accountId,
    { userHome: input.userHome }
  )
  const [legacyPath, unifiedPath, flagPath] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) =>
    join(appDataDir, n)
  )
  await Promise.all([legacyPath, unifiedPath, flagPath].map(assertRegularOrAbsent))
  const tokenPath = join(appDataDir, slots.antigravityTokenFileForSlot(slot))
  await writeCredentialFileAtomic(
    tokenPath,
    Buffer.from(input.credentials, 'utf8'),
    undefined,
    true
  )
  if (slot === 'unified') {
    await assertRegularOrAbsent(flagPath)
    await writeCredentialFileAtomic(flagPath, Buffer.alloc(0), undefined, true)
  }
  for (const stale of slot === 'unified' ? [legacyPath] : [flagPath, unifiedPath]) {
    await assertRegularOrAbsent(stale)
    await fs.rm(stale, { force: true })
  }
  return { profileDir, appDataDir, slot, tokenPath }
}
