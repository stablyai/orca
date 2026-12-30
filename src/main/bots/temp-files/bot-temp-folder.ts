// Dedicated per-bot temporary directories stored outside each bot's home folder under Orca's userData.
import { createHash } from 'node:crypto'
import { lstat, mkdir, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

const BOT_TEMP_DIR_NAME = 'bot-temp'
const SAFE_BOT_TEMP_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export function botTempRootFor(userDataDirectory: string = getProfileUserDataPath()): string {
  return join(userDataDirectory, BOT_TEMP_DIR_NAME)
}

/** Returns the profile's bot temp root when an app environment is installed; null in isolated unit tests. */
export function tryBotTempRoot(): string | null {
  return hasAppEnvironment() ? botTempRootFor() : null
}

/** Maps a bot ID to a single cross-platform safe directory segment that can never escape its parent. */
export function botTempFolderName(botId: string): string {
  if (
    SAFE_BOT_TEMP_SEGMENT.test(botId) &&
    !WINDOWS_RESERVED_NAME.test(botId) &&
    !botId.toLowerCase().startsWith('hash-')
  ) {
    return botId
  }
  const digest = createHash('sha256').update(botId, 'utf8').digest('hex').slice(0, 32)
  return `hash-${digest}`
}

export function botTempFolderFor(botId: string, tempRoot: string = botTempRootFor()): string {
  return join(tempRoot, botTempFolderName(botId))
}

/** Lazily ensures the bot's dedicated temp folder exists without following symlinks. */
export async function ensureBotTempFolder(
  botId: string,
  tempRoot: string = botTempRootFor()
): Promise<string> {
  await mkdir(tempRoot, { recursive: true })
  const dir = botTempFolderFor(botId, tempRoot)
  const existing = await lstat(dir).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : Promise.reject(error)
  )
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(`Bot temp path is not a regular directory: ${dir}`)
    }
    return dir
  }
  await mkdir(dir, { recursive: true })
  return dir
}

/** Removes a deleted bot's dedicated temp folder safely without following symlinks. */
export async function removeBotTempFolder(botId: string, tempRoot?: string): Promise<void> {
  const root = tempRoot ?? tryBotTempRoot()
  if (!root) {
    return
  }
  const dir = botTempFolderFor(botId, root)
  const existing = await lstat(dir).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? null : Promise.reject(error)
  )
  if (!existing) {
    return
  }
  if (existing.isSymbolicLink()) {
    await unlink(dir)
    return
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
