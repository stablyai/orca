import { BOT_IMPORT_REPLY_FILE } from '../../shared/bots/bot-import'
import type { Bot } from '../../shared/bot-types'
import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotControllerDependencies } from './bot-controller'
import { persistBotStore, requireBotStore, requireStoredBot } from './bot-controller-store'
import {
  assertBotOwnsHome,
  assertPathInsideBotHome,
  botHomeFolder,
  containedBotHomeFilesystem,
  isBotsProjectGroup,
  joinBotHomePath
} from './bot-home'

type HomeStore = Required<Pick<RuntimeStore, 'getProjectGroups' | 'createProjectGroup'>>
type HomeRecord = { folder: string; folderWorkspaceId: string }

/** Reserves `<bots root>/<slug>` (else `<slug>-2`...) and makes its folder workspace in the
 *  hidden Bots group: a bot's home, or a group's. `fill` writes into the folder first; a failure
 *  removes the freshly reserved folder, which holds nothing of the user's yet. */
export async function makeBotsHome(
  deps: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem' | 'createFolderWorkspace'>,
  store: HomeStore,
  slug: string,
  name: string,
  agent: Bot['agent'],
  fill: (path: string, folder: string) => Promise<void> = async () => {}
): Promise<HomeRecord> {
  const botsRoot = deps.botsRoot()
  const fs = containedBotHomeFilesystem(deps.filesystem, botsRoot)
  const folder = await reserveFolder({ filesystem: fs }, botsRoot, slug)
  const path = botHomeFolder({ folder }, botsRoot)
  try {
    await fill(path, folder)
    const workspace = await deps.createFolderWorkspace({
      projectGroupId: botsGroupId(store, botsRoot),
      name,
      folderPath: path,
      createdWithAgent: agent
    })
    return { folder, folderWorkspaceId: workspace.id }
  } catch (error) {
    await fs.removeTree(path)
    throw error
  }
}

function botsGroupId(store: HomeStore, botsRoot: string): string {
  const existing = store.getProjectGroups().find((group) => isBotsProjectGroup(group, botsRoot))
  return (
    existing ??
    store.createProjectGroup({
      name: 'Bots',
      parentPath: botsRoot,
      createdFrom: 'manual'
    })
  ).id
}

/** A folder already on disk may be a kept or another profile's bot, so it is never reused. */
async function reserveFolder(
  deps: Pick<BotControllerDependencies, 'filesystem'>,
  botsRoot: string,
  slug: string
): Promise<string> {
  for (let suffix = 1; ; suffix++) {
    const folder = suffix === 1 ? slug : `${slug}-${suffix}`
    if (await deps.filesystem.reserveDirectory(botHomeFolder({ folder }, botsRoot))) {
      return folder
    }
  }
}

/** Stores an imported bot's reply inside its managed Bot Home; refuses any out-of-home target. */
export async function writeBotImportReply(
  deps: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem'>,
  bot: Pick<Bot, 'folder'>,
  reply: string | undefined
): Promise<void> {
  const trimmed = reply?.trim()
  if (!trimmed) {
    return
  }
  const botsRoot = deps.botsRoot()
  const fs = containedBotHomeFilesystem(deps.filesystem, botsRoot)
  const home = botHomeFolder(bot, botsRoot)
  const importDir = joinBotHomePath(home, 'import')
  const replyPath = joinBotHomePath(home, BOT_IMPORT_REPLY_FILE)
  assertPathInsideBotHome(home, importDir, botsRoot)
  assertPathInsideBotHome(home, replyPath, botsRoot)
  await fs.makeDirectory(importDir)
  await fs.writeText(replyPath, `${trimmed}\n`)
}

/** Tears down a bot's automations, group memberships, home workspace, and (when requested) managed home folder. */
export async function teardownBotHomeAndWorkspaces(
  deps: Pick<
    BotControllerDependencies,
    | 'botsRoot'
    | 'filesystem'
    | 'deleteBotAutomations'
    | 'leaveBotGroups'
    | 'retireBotSessions'
    | 'deleteFolderWorkspace'
  >,
  bot: Pick<Bot, 'id' | 'folder' | 'folderWorkspaceId'>,
  hasFolderWorkspace: boolean,
  deleteFolder: boolean | undefined,
  retirementOptions?: { waitTimeoutMs?: number; skipRetireSessions?: boolean }
): Promise<void> {
  const botsRoot = deps.botsRoot()
  const fs = containedBotHomeFilesystem(deps.filesystem, botsRoot)
  const folderPath = botHomeFolder(bot, botsRoot)
  if (deleteFolder) {
    await assertBotOwnsHome(fs, folderPath, bot.id, botsRoot)
  }
  await deps.deleteBotAutomations(bot.id)
  await deps.leaveBotGroups?.(bot.id)
  if (!retirementOptions?.skipRetireSessions) {
    await deps.retireBotSessions?.(bot.id, retirementOptions)
  }
  if (hasFolderWorkspace) {
    await deps.deleteFolderWorkspace(bot.folderWorkspaceId)
  }
  if (deleteFolder) {
    await fs.removeTree(folderPath)
  }
}

/** Retires external sessions outside the global controller queue so a slow provider stop never stalls other bots. */
export async function deleteBotOutsideGlobalQueue(
  deps: BotControllerDependencies,
  deletingIds: Set<string>,
  serialize: <T>(work: () => Promise<T>) => Promise<T>,
  { botId, deleteFolder }: BotDeleteParams
): Promise<{ deleted: boolean }> {
  await serialize(async () => {
    if (deletingIds.has(botId)) {
      throw new Error('bot_delete_in_progress')
    }
    const store = requireBotStore(deps.getStore())
    const bot = requireStoredBot(store, botId)
    if (deleteFolder) {
      const botsRoot = deps.botsRoot()
      const fs = containedBotHomeFilesystem(deps.filesystem, botsRoot)
      await assertBotOwnsHome(fs, botHomeFolder(bot, botsRoot), bot.id, botsRoot)
    }
    deletingIds.add(botId)
  })
  try {
    await deps.retireBotSessions?.(botId)
    return await serialize(async () => {
      const store = requireBotStore(deps.getStore())
      const bot = requireStoredBot(store, botId)
      const hasWorkspace = store
        .getFolderWorkspaces()
        .some((entry) => entry.id === bot.folderWorkspaceId)
      await teardownBotHomeAndWorkspaces(deps, bot, hasWorkspace, deleteFolder, {
        skipRetireSessions: true
      })
      store.removeBot(bot)
      await persistBotStore(store)
      deps.forgetBot?.(bot.id)
      deps.notifyBotsWritten(true)
      return { deleted: true }
    })
  } finally {
    deletingIds.delete(botId)
  }
}
