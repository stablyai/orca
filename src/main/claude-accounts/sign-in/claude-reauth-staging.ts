import { randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { updateClaudeGlobalConfig } from '../../claude/configuration/claude-folder-trust-file'
import { runWslClaudeStagingScript } from '../profiles/wsl/claude-profile-wsl-router'
import type { ClaudeAccountFolder } from '../runtime-auth-service'
import type { ClaudeAccountSelectionTarget } from '../selection/runtime-selection'
import { deleteClaudeKeychainCredentials } from '../runtime-auth/keychain-mutations'
import { claudeStateFileAsync, invalidateClaudeFolderLoginCache } from './claude-account-folder'
import {
  transferStagedClaudeCredentials,
  writeGuestSecretFile,
  writeSecretFileAtomically
} from './claude-reauth-credentials'
import { readClaudeStateObjectAsync } from './claude-state-login'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const REAUTH_STAGING_PREFIX = '.reauth-'
const SETTINGS_FILE = 'settings.json'

/** Resolve the concrete WSL distro even for legacy saved rows with null `wslDistro`. */
function resolveWslDistro(
  folder: ClaudeAccountFolder,
  target: ClaudeAccountSelectionTarget
): string | null {
  if (target.runtime !== 'wsl') {
    return null
  }
  const distro = target.wslDistro?.trim() || parseWslUncPath(folder.readPath)?.distro || null
  if (!distro) {
    throw new Error('Choose a WSL distro before signing in.')
  }
  return distro
}

async function invalidateStagingCache(readPath: string): Promise<void> {
  const stateFile = await claudeStateFileAsync(readPath).catch(() => null)
  if (stateFile) {
    invalidateClaudeFolderLoginCache(stateFile)
  }
}

/** Rejects when the staged login survives, in the folder or in the macOS Keychain. */
async function removeHostStagingDir(dirPath: string): Promise<void> {
  await invalidateStagingCache(dirPath)
  const keychainLeft = await deleteClaudeKeychainCredentials(dirPath).catch((error: unknown) => {
    console.warn('[claude-accounts] Could not remove staged Keychain credentials:', error)
    return [dirPath]
  })
  if (keychainLeft.length > 0) {
    // The folder names its Keychain items, so keeping it lets the next sign-in's sweep retry them.
    throw new Error(`Staged Keychain credentials were left: ${keychainLeft.join(', ')}`)
  }
  await rm(dirPath, {
    recursive: true,
    force: true,
    maxRetries: WINDOWS_RM_MAX_RETRIES,
    retryDelay: WINDOWS_RM_RETRY_DELAY_MS
  })
}

async function isDefinitivelyCorruptStateFile(filePath: string): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return false
  }
  try {
    return !isPlainRecord(parseJsonWithoutByteOrderMark(raw))
  } catch {
    return true
  }
}

/** Create an isolated sibling folder so a refused or failed re-auth never touches the saved login. */
export async function createClaudeReauthStagingFolder(
  realFolder: ClaudeAccountFolder,
  target: ClaudeAccountSelectionTarget
): Promise<ClaudeAccountFolder> {
  const dirName = `${REAUTH_STAGING_PREFIX}${randomUUID()}`
  const wslDistro = resolveWslDistro(realFolder, target)
  if (wslDistro) {
    const parent = posix.dirname(realFolder.configDir)
    const staging = posix.join(parent, dirName)
    await runWslClaudeStagingScript(
      wslDistro,
      'rm -rf -- "$1"/.reauth-* && mkdir -p -m 700 -- "$2" && if [ -f "$3" ] && [ ! -L "$3" ]; then cp -- "$3" "$4"; fi',
      [
        parent,
        staging,
        posix.join(realFolder.configDir, SETTINGS_FILE),
        posix.join(staging, SETTINGS_FILE)
      ]
    )
    return { configDir: staging, readPath: toWindowsWslPath(staging, wslDistro) }
  }
  const parentDir = dirname(realFolder.readPath)
  for (const name of await readdir(parentDir).catch(() => [])) {
    if (name.startsWith(REAUTH_STAGING_PREFIX)) {
      await removeHostStagingDir(join(parentDir, name)).catch((e: unknown) =>
        console.warn('[claude-accounts] Could not remove stale re-auth staging folder:', e)
      )
    }
  }
  const stagingDir = join(parentDir, dirName)
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await chmod(stagingDir, 0o700)
  }
  const realSettings = join(realFolder.readPath, SETTINGS_FILE)
  await lstat(realSettings)
    .then((s) => (s.isFile() ? copyFile(realSettings, join(stagingDir, SETTINGS_FILE)) : undefined))
    .catch((e: unknown) => {
      if (!isDefinitiveAbsence(e)) {
        console.warn('[claude-accounts] Could not copy settings.json to staging folder:', e)
      }
    })
  return { configDir: stagingDir, readPath: stagingDir }
}

export async function removeClaudeReauthStagingFolder(
  stagingFolder: ClaudeAccountFolder,
  target: ClaudeAccountSelectionTarget
): Promise<void> {
  const wslDistro = resolveWslDistro(stagingFolder, target)
  if (wslDistro) {
    await invalidateStagingCache(stagingFolder.readPath)
    if (posix.basename(stagingFolder.configDir).startsWith(REAUTH_STAGING_PREFIX)) {
      await runWslClaudeStagingScript(wslDistro, 'rm -rf -- "$1"', [stagingFolder.configDir])
    }
    return
  }
  if (basename(stagingFolder.readPath).startsWith(REAUTH_STAGING_PREFIX)) {
    await removeHostStagingDir(stagingFolder.readPath)
  }
}

/** Promote a validated staging login (credentials + oauthAccount) into the real account folder. */
export async function commitClaudeReauthStagingFolder(
  stagingFolder: ClaudeAccountFolder,
  realFolder: ClaudeAccountFolder,
  target: ClaudeAccountSelectionTarget,
  preserveExistingCredentials: boolean
): Promise<void> {
  const wslDistro = resolveWslDistro(realFolder, target)
  const stagingStateFile = await claudeStateFileAsync(stagingFolder.readPath)
  const stagingState = await readClaudeStateObjectAsync(stagingStateFile)
  if (
    stagingState.kind !== 'parsed' ||
    !stagingState.value ||
    !isPlainRecord(stagingState.value.oauthAccount)
  ) {
    throw new Error('Claude login completed, but Orca could not read the new account state.')
  }
  const nextOAuth = stagingState.value.oauthAccount
  const realStateFile = await claudeStateFileAsync(realFolder.readPath)
  const rollback = await transferStagedClaudeCredentials(
    stagingFolder,
    realFolder,
    wslDistro,
    preserveExistingCredentials
  )
  try {
    const outcome = await updateClaudeGlobalConfig(
      realStateFile,
      (current) =>
        Object.keys(current).length === 0
          ? { kind: 'changed', config: { ...stagingState.value, oauthAccount: nextOAuth } }
          : JSON.stringify(current.oauthAccount) === JSON.stringify(nextOAuth)
            ? { kind: 'unchanged' }
            : { kind: 'changed', config: { ...current, oauthAccount: nextOAuth } },
      { createMissing: true }
    )
    if (
      outcome === 'missing-config' ||
      (outcome === 'unreadable' && (await isDefinitivelyCorruptStateFile(realStateFile)))
    ) {
      const json = `${JSON.stringify({ ...stagingState.value, oauthAccount: nextOAuth }, null, 2)}\n`
      await (wslDistro
        ? writeGuestSecretFile(
            wslDistro,
            posix.join(realFolder.configDir, basename(realStateFile)),
            json
          )
        : writeSecretFileAtomically(realStateFile, Buffer.from(json, 'utf8')))
    } else if (outcome !== 'updated' && outcome !== 'unchanged') {
      throw new Error(`Could not update the Claude account state (${outcome}).`)
    }
  } catch (error) {
    await rollback().catch((e: unknown) =>
      console.warn('[claude-accounts] Could not restore credentials after state update failed:', e)
    )
    throw error
  } finally {
    invalidateClaudeFolderLoginCache(realStateFile)
    invalidateClaudeFolderLoginCache(stagingStateFile)
  }
}
