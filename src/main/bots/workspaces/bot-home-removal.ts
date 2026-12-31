// What a deleted bot's home folder becomes: only the folder Orca made for this bot, and only when nothing
// else uses it, goes to the Trash, or for good on a host without one.
import { lstat, readdir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type { BotDeleteFolder } from '#shared/bots/deletion/bot-delete-plan'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { getOrcaProfileStateDatabaseFile } from '#shared/orca-profiles/profile-state-storage-paths'
import { hostTrash } from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { openProfileStateDatabaseReadOnly } from '../../persistence/profile-state/database/profile-state-database'
import { readProfileStateDomainsWithRevisionFromDatabase } from '../../persistence/profile-state/documents/profile-state-domain-reader'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { dataFoldersSharingState } from '../core/profile-state-root'
import { botHomeFolder, botsRootFolder, localBotHomeFilesystem } from './bot-home'

type Stays = NonNullable<BotDeleteFolder['why']>

export async function planBotFolder(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<BotDeleteFolder> {
  const path = botHomeFolder(bot)
  if (await isGone(path)) {
    return { path, result: 'gone' }
  }
  const why = await whyFolderStays(runtime, bot, path)
  if (why) {
    return { path, result: 'stays', why }
  }
  const trash = process.platform === 'win32' ? 'recycle-bin' : 'trash'
  return { path, result: trashOf(runtime) ? trash : 'erased' }
}

/** A headless desktop build has the call but no desktop whose Trash a person could open. */
const trashOf = (runtime: OrcaRuntimeService) =>
  runtime.parts.window.headlessServer ? null : hostTrash()

export const isGone = (path: string): Promise<boolean> =>
  lstat(path).then(() => false, isDefinitiveAbsence)

async function whyFolderStays(
  runtime: OrcaRuntimeService,
  bot: Bot,
  path: string
): Promise<Stays | undefined> {
  if (!(await isOwnHome(bot, path))) {
    return 'not-its-own'
  }
  const store = runtime.parts.host.requireStore()
  const uses = (used: { folderPath?: string; path?: string; connectionId?: string | null }) =>
    !used.connectionId && isPathInsideOrEqual(path, used.folderPath ?? used.path ?? '')
  if (
    store.getRepos().some(uses) ||
    store.getFolderWorkspaces().some((entry) => entry.id !== bot.folderWorkspaceId && uses(entry))
  ) {
    return 'in-use'
  }
  return (await otherOrcaHasBot(runtime, bot.id)) ? 'other-orca' : undefined
}

/** A real folder directly in the bots folder whose bot.json names this bot. */
async function isOwnHome(bot: Bot, path: string): Promise<boolean> {
  try {
    const [stats, real, root] = await Promise.all([
      lstat(path),
      realpath(path),
      realpath(botsRootFolder())
    ])
    const record: unknown = JSON.parse(
      (await localBotHomeFilesystem.readText(join(path, 'bot.json'))) ?? 'null'
    )
    return (
      stats.isDirectory() &&
      dirname(real) === root &&
      typeof record === 'object' &&
      record !== null &&
      'id' in record &&
      record.id === bot.id
    )
  } catch {
    return false
  }
}

function profileListsBot(databasePath: string, profileId: string, botId: string): boolean {
  try {
    // Its own Orca checks the file's integrity; this only looks for one id in it.
    const { db } = openProfileStateDatabaseReadOnly(databasePath, profileId, {
      verifyIntegrity: false
    })
    try {
      const read = readProfileStateDomainsWithRevisionFromDatabase(db, [
        'bots',
        'botsNewerAgents',
        'botsOverLimits'
      ])
      return (
        read.kind === 'values' &&
        [...read.values.values()].some(
          (bots) => Array.isArray(bots) && bots.some((entry) => entry?.id === botId)
        )
      )
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

/** Another profile or Orca install on the same bots folder; one that can't be read counts as none. */
async function otherOrcaHasBot(runtime: OrcaRuntimeService, botId: string): Promise<boolean> {
  const served = runtime.parts.bots.servedOrcaProfileId
  for (const folder of dataFoldersSharingState()) {
    const profiles = await readdir(join(folder, 'profiles')).catch(() => [])
    for (const profile of profiles) {
      if (folder === getCanonicalUserDataPath() && profile === (served ?? profile)) {
        continue
      }
      if (profileListsBot(getOrcaProfileStateDatabaseFile(profile, folder), profile, botId)) {
        return true
      }
    }
  }
  return false
}

/** Where a folder that goes for good waits meanwhile, so a cut never leaves half a home. */
const erasingFolder = (botId: string): string => join(botsRootFolder(), `.deleted-${botId}`)

/** Takes the folder away in one step; a refused Trash leaves it where it is. */
export async function takeBotFolderAway(
  runtime: OrcaRuntimeService,
  botId: string,
  { path }: BotDeleteFolder
): Promise<void> {
  const trash = trashOf(runtime)
  try {
    await (trash ? trash(path) : rename(path, erasingFolder(botId)))
  } catch (error) {
    // Some systems move it and then report a failure.
    if (await isGone(path)) {
      return
    }
    console.warn('[bots] could not take a deleted bot folder away', error)
    const place = process.platform === 'win32' ? 'the Recycle Bin' : 'the Trash'
    throw new InvalidArgumentError(
      trash
        ? `Couldn't move ${path} to ${place}. The bot and its chats are still here.`
        : `Couldn't delete ${path}. The bot and its chats are still here.`
    )
  }
}

export const eraseTakenFolder = (botId: string): Promise<void> =>
  rm(erasingFolder(botId), { recursive: true, force: true, maxRetries: 3 })
