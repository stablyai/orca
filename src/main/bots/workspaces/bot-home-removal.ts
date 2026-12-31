// A deleted bot's home folder goes to the Trash: only the folder Orca made for this bot, and only when
// no project or workspace is inside. Without a Trash it stays, so no folder is ever deleted for good.
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { collapseHomePath } from '#shared/skills/bundled/bundled-skill-locations'
import { splitWorktreeId } from '#shared/worktree/id'
import { hostTrash } from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { botHomeFolder, botsRootFolder, localBotHomeFilesystem } from './bot-home'

export async function planBotFolder(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<BotDeletePlan['folder']> {
  const path = botHomeFolder(bot)
  if (await isGone(path)) {
    return 'gone'
  }
  if (!(await isOwnHome(bot, path))) {
    return 'not-its-own'
  }
  if (await holdsWorkspace(runtime, bot, await realpath(path))) {
    return 'in-use'
  }
  if (!trashOf(runtime)) {
    return 'no-trash'
  }
  return process.platform === 'win32' ? 'recycle-bin' : 'trash'
}

/** A headless desktop build has the call but no desktop whose Trash a person could open. */
const trashOf = (runtime: OrcaRuntimeService) =>
  runtime.parts.window.headlessServer ? null : hostTrash()

export const isGone = (path: string): Promise<boolean> =>
  lstat(path).then(() => false, isDefinitiveAbsence)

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

/** Any project, worktree or other workspace of this computer in the folder, also by way of a link. */
async function holdsWorkspace(
  runtime: OrcaRuntimeService,
  bot: Bot,
  home: string
): Promise<boolean> {
  const store = runtime.parts.host.requireStore()
  const paths = [
    ...store.getRepos().flatMap((repo) => (isRepoOnCatalogHost(repo) ? [repo.path] : [])),
    ...store
      .getFolderWorkspaces()
      .flatMap((entry) =>
        entry.id === bot.folderWorkspaceId || entry.connectionId ? [] : [entry.folderPath]
      ),
    ...Object.keys(store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID)).flatMap(
      (id) => splitWorktreeId(id)?.worktreePath ?? []
    ),
    ...(runtime.parts.catalog.resolvedWorktrees.peek()?.worktrees ?? []).map(({ path }) => path)
    // Resolving a WSL path can wake its distro.
  ].filter((path) => !wslDistroForPath(path))
  const real = await mapWithConcurrency(paths, 16, (path) => realpath(path).catch(() => path))
  return real.some((path) => isPathInsideOrEqual(home, path))
}

/** Moves the folder in one step; a refused Trash leaves it where it is. */
export async function moveBotFolderToTrash(runtime: OrcaRuntimeService, bot: Bot): Promise<void> {
  const path = botHomeFolder(bot)
  try {
    await trashOf(runtime)?.(path)
  } catch (error) {
    // Some systems move it and then report a failure.
    if (await isGone(path)) {
      return
    }
    console.warn('[bots] could not move a deleted bot folder to the Trash', error)
    throw new BotFailureError(
      process.platform === 'win32' ? 'deleteRecycleBinFailed' : 'deleteTrashFailed',
      { path: collapseHomePath(path, homedir()) }
    )
  }
}
