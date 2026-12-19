import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME as APP,
  AntigravityProfilePathError,
  antigravityProfileDir,
  ensureAntigravityProfileDir as ensureDir,
  readRegularNoFollowBounded
} from './antigravity-profile-paths'

export { isExcludedAntigravityProfileName } from './antigravity-profile-bridge'

const HOOKS_REL = 'config/hooks.json'
const INST_ID_REL = `${APP}/installation_id`
const MAX_CREDENTIAL_BYTES = 64 * 1024
const ABSENT: bridge.ValidatedExternalSource = { status: 'absent' }
const profileCredLocks = new Map<string, Promise<unknown>>()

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
type ProfileCredInput = { userDataDir: string; accountId: string; userHome?: string }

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
  const warnings: string[] =
    geminiRoot.status === 'error' ? [bridge.errorMessage(geminiRoot.error)] : []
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
    if (!scanned) {
      continue
    }
    const apply =
      platform === 'win32'
        ? mirror.applyScannedMirrorDir(dir, rel, scanned, manifest)
        : mirror.applyScannedPosixLinkDir(dir, rel, scanned, manifest, scan.userGemini, platform)
    await apply.catch(warn)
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

const assertRegularOrAbsent = async (p: string) => {
  const e = await lstatIfPresent(p)
  if (e && (e.isSymbolicLink() || !e.isFile())) {
    throw new AntigravityProfilePathError(`Refusing non-regular credential target: ${p}`)
  }
}

async function assertValidSlotToken(tokenPath: string, slot: slots.AntigravityCredentialSlot) {
  const raw = await readRegularNoFollowBounded(tokenPath, MAX_CREDENTIAL_BYTES)
  const text = raw.toString('utf8')
  if (!text.trim()) {
    throw new Error(`Missing or empty ${slot} credential token: ${tokenPath}`)
  }
  const parsed = parseAntigravityNativeCredential(text)
  if (slots.antigravityCredentialSlotOf(parsed) !== slot) {
    throw new Error(`Credential token at ${tokenPath} does not match ${slot} slot`)
  }
}

function withProfileCredLock<T>(profileDir: string, fn: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? profileDir.toLowerCase() : profileDir
  const prev = profileCredLocks.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(fn)
  profileCredLocks.set(key, next)
  const release = () => {
    if (profileCredLocks.get(key) === next) {
      profileCredLocks.delete(key)
    }
  }
  next.then(release, release)
  return next
}

async function applySlot<S extends slots.AntigravityCredentialSlot>(
  { userDataDir, accountId, userHome }: ProfileCredInput,
  slot: S,
  credentials?: string
) {
  const lockKey = antigravityProfileDir(userDataDir, accountId)
  return withProfileCredLock(lockKey, async () => {
    const { profileDir, appDataDir } = await ensureDir(userDataDir, accountId, { userHome })
    const [legacy, unified, flag] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) => join(appDataDir, n))
    await Promise.all([legacy, unified, flag].map(assertRegularOrAbsent))
    const tokenPath = join(appDataDir, slots.antigravityTokenFileForSlot(slot))
    if (credentials !== undefined) {
      await writeCredentialFileAtomic(tokenPath, Buffer.from(credentials, 'utf8'), undefined, true)
    }
    await assertValidSlotToken(tokenPath, slot)
    if (slot === 'unified') {
      await assertRegularOrAbsent(flag)
      await writeCredentialFileAtomic(flag, Buffer.alloc(0), undefined, true)
    }
    for (const stale of slot === 'unified' ? [legacy] : [flag, unified]) {
      await assertRegularOrAbsent(stale)
      await fs.rm(stale, { force: true })
    }
    return { profileDir, appDataDir, slot, tokenPath }
  })
}

/** Completes an interrupted unified seed by writing the missing marker after verifying the unified token. */
export const completeManagedProfileUnifiedFlag = (input: ProfileCredInput) =>
  applySlot(input, 'unified')

/** Atomically seeds one managed profile's private credential slot and clears stale sibling files. */
export function seedManagedProfileCredential(input: ProfileCredInput & { credentials: string }) {
  const slot = slots.antigravityCredentialSlotOf(
    parseAntigravityNativeCredential(input.credentials)
  )
  return applySlot(input, slot, input.credentials)
}
