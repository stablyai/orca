import * as fs from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lstatIfPresent, mergeDirectoryIntoLink } from '../../filesystem/merged-directory-link'
import { linkAntigravityFolder } from '../antigravity-chat-user-skills'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import { shareAntigravityInstallationId } from '../antigravity-installation-id'
import { readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import * as paths from './antigravity-profile-paths'

const APP = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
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
  'config/hooks.json',
  `${APP}/mcp_oauth_tokens.json`,
  `${APP}/settings.json`
] as const
export const ANTIGRAVITY_HISTORY_DIRS = [`${APP}/conversations`, `${APP}/brain`] as const
const EXCLUDED = new Set([
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  'cache',
  '.cli-server.json',
  'lock'
])
const EXCLUDED_SUFFIX =
  /(?:\.lock(?:\.[^./\\]+)?|\.lck|\.sqlite3?(?:-wal|-shm)?|\.db(?:-wal|-shm)?)$/i

/** Hard exclusion guard: credentials, cache, server state, locks, and SQLite stay isolated. */
export const isExcludedAntigravityProfileName = (name: string): boolean =>
  EXCLUDED.has(name.toLowerCase()) ||
  EXCLUDED_SUFFIX.test(name) ||
  slots.isAgyLoginTempFileName(name)

const statOrNull = (p: string) =>
  fs.stat(p).catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))
const joinRel = (base: string, relPath: string) => join(base, ...relPath.split('/'))
const mkdirPrivate = (dir: string) => fs.mkdir(dir, { recursive: true, mode: 0o700 })

async function syncBridgedFile(
  profileDir: string,
  target: string,
  source: string,
  platform: NodeJS.Platform
): Promise<void> {
  if (platform === 'win32') {
    await paths.assertContainedNonSymlinkPath(profileDir, target)
    const content = await readBoundedUserFile(source).catch(() => null)
    const existing = await lstatIfPresent(target)
    const regular = Boolean(existing?.isFile() && !existing.isSymbolicLink())
    if (!content) {
      await (regular ? fs.rm(target, { force: true }) : undefined)
      return
    }
    if (
      regular &&
      Number(existing!.size) === content.length &&
      (await fs.readFile(target).catch(() => null))?.equals(content)
    ) {
      return
    }
    await mkdirPrivate(dirname(target))
    return writeFileDurable(durableWriteTempPath(target), target, content, 0o600)
  }
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(target))
  const [srcInfo, existing] = await Promise.all([statOrNull(source), lstatIfPresent(target)])
  const sameLink =
    existing?.isSymbolicLink() &&
    resolve(dirname(target), await fs.readlink(target)) === resolve(source)
  if (!srcInfo?.isFile()) {
    await (sameLink ? fs.unlink(target) : undefined)
    return
  }
  if (sameLink || (existing && !existing.isSymbolicLink() && !existing.isFile())) {
    return
  }
  await (existing ? fs.unlink(target) : undefined)
  await mkdirPrivate(dirname(target))
  await fs.symlink(source, target, 'file')
}

async function mirrorDirBounded(
  profileDir: string,
  srcDir: string,
  dstDir: string,
  budget: { files: number; bytes: number },
  depth: number
): Promise<void> {
  if (depth > 8) {
    return
  }
  await paths.assertContainedNonSymlinkPath(profileDir, dstDir)
  if (!(await statOrNull(srcDir))?.isDirectory()) {
    const existing = await lstatIfPresent(dstDir)
    await (existing?.isDirectory() && !existing.isSymbolicLink()
      ? fs.rm(dstDir, { recursive: true, force: true })
      : undefined)
    return
  }
  await mkdirPrivate(dstDir)
  const kept = new Set<string>()
  for (const name of await fs.readdir(srcDir)) {
    if (isExcludedAntigravityProfileName(name)) {
      continue
    }
    const [src, dst] = [join(srcDir, name), join(dstDir, name)]
    const info = await fs.stat(src).catch(() => null)
    if (info?.isDirectory()) {
      kept.add(name)
      await mirrorDirBounded(profileDir, src, dst, budget, depth + 1)
    } else if (
      info?.isFile() &&
      budget.files < 500 &&
      info.size <= ANTIGRAVITY_SETTINGS_MAX_BYTES &&
      budget.bytes + info.size <= 16 * 1024 * 1024
    ) {
      budget.files += 1
      budget.bytes += info.size
      kept.add(name)
      await syncBridgedFile(profileDir, dst, src, 'win32')
    }
  }
  for (const name of (await fs.readdir(dstDir).catch(() => [])).filter((n) => !kept.has(n))) {
    await fs.rm(join(dstDir, name), { recursive: true, force: true })
  }
}

/** Prepares an isolated Antigravity profile without mutating external `~/.gemini`. */
export async function prepareAntigravityProfile(input: {
  userDataDir: string
  accountId: string
  userHome: string
  platform?: NodeJS.Platform
}) {
  const { userDataDir, accountId, userHome, platform = process.platform } = input
  const warnings: string[] = []
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    userDataDir,
    accountId,
    { userHome }
  )
  const userGemini = join(userHome, '.gemini')
  const warn = (e: unknown) => warnings.push(e instanceof Error ? e.message : String(e))
  const placeFile = (src: string, dst: string) => syncBridgedFile(profileDir, dst, src, platform)
  for (const relPath of ANTIGRAVITY_BRIDGED_DIRS) {
    const [src, dst] = [joinRel(userGemini, relPath), joinRel(profileDir, relPath)]
    await (
      platform === 'win32'
        ? mirrorDirBounded(profileDir, src, dst, { files: 0, bytes: 0 }, 0)
        : paths
            .assertContainedNonSymlinkPath(profileDir, dirname(dst))
            .then(() => linkAntigravityFolder(dst, src, platform))
    ).catch(warn)
  }
  for (const relPath of ANTIGRAVITY_BRIDGED_FILES) {
    await placeFile(joinRel(userGemini, relPath), joinRel(profileDir, relPath)).catch(warn)
  }
  if ((await fs.stat(join(userGemini, APP, 'installation_id')).catch(() => null))?.isFile()) {
    await shareAntigravityInstallationId(join(userGemini, APP), appDataDir, placeFile)
  }
  const realProfile = await fs.realpath(profileDir)
  for (const relPath of ANTIGRAVITY_HISTORY_DIRS) {
    const [source, destination] = [joinRel(profileDir, relPath), joinRel(userGemini, relPath)]
    if ((await statOrNull(destination))?.isDirectory()) {
      const rel = relative(realProfile, await fs.realpath(destination))
      if (rel && (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) {
        await mkdirPrivate(dirname(source))
        await mergeDirectoryIntoLink({ source, destination, platform, onWarning: warn }).catch(warn)
      }
    }
  }
  return { profileDir, appDataDir, warnings }
}

const assertRegularOrAbsent = async (filePath: string) => {
  const entry = await lstatIfPresent(filePath)
  if (entry && (entry.isSymbolicLink() || !entry.isFile())) {
    throw new paths.AntigravityProfilePathError(
      `Refusing non-regular credential target: ${filePath}`
    )
  }
}

/** Atomically seeds one managed profile's private credential slot and clears stale sibling files. */
export async function seedManagedProfileCredential(input: {
  userDataDir: string
  accountId: string
  credentials: string
  userHome?: string
}) {
  const { userDataDir, accountId, credentials, userHome } = input
  const slot = slots.antigravityCredentialSlotOf(parseAntigravityNativeCredential(credentials))
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    userDataDir,
    accountId,
    { userHome }
  )
  const [legacyPath, unifiedPath, flagPath] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) =>
    join(appDataDir, n)
  )
  await Promise.all([legacyPath, unifiedPath, flagPath].map(assertRegularOrAbsent))
  const tokenPath = join(appDataDir, slots.antigravityTokenFileForSlot(slot))
  await writeCredentialFileAtomic(tokenPath, Buffer.from(credentials, 'utf8'), undefined, true)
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
