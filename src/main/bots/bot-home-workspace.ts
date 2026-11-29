import { BOT_IMPORT_REPLY_FILE } from '../../shared/bots/bot-import'
import type { Bot } from '../../shared/bot-types'
import { proposalSoul } from '../../shared/bots/bot-proposal'
import { botTemplate } from '../../shared/bots/bot-templates'
import { templateBotFolderName } from '../../shared/bots/bot-template-view'
import type { BotCreateParams, BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotControllerDependencies } from './bot-controller'
import {
  type BotAllocationCheckpoint,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import {
  assertBotOwnsHome,
  assertPathInsideBotHome,
  botHomeFolder,
  containedBotHomeFilesystem,
  isBotsProjectGroup,
  joinBotHomePath,
  writeBotHome
} from './bot-home'

export type HomeStore = Required<Pick<RuntimeStore, 'getProjectGroups' | 'createProjectGroup'>>
type HomeRecord = { folder: string; folderWorkspaceId: string }
type HomeDeps = Pick<BotControllerDependencies, 'botsRoot' | 'filesystem' | 'createFolderWorkspace'>

export async function allocateBotHome(
  deps: HomeDeps,
  store: HomeStore,
  draft: Omit<Bot, 'folder' | 'folderWorkspaceId'>,
  input: BotCreateParams,
  checkpoint?: BotAllocationCheckpoint
): Promise<HomeRecord> {
  const { name, agent, id, templateId } = draft
  const slug = templateBotFolderName(name, botTemplate(templateId), input.templateNameShown)
  const folder = checkpoint ? `${slug}-${id}` : slug
  await checkpoint?.({ ...draft, folder, folderWorkspaceId: id })
  const soul = input.seed ? proposalSoul(name, input.seed) : undefined
  const fill = (path: string, folder: string) =>
    writeBotHome(
      deps.filesystem,
      path,
      { ...draft, folder, folderWorkspaceId: '' },
      soul,
      deps.botsRoot()
    )
  return makeBotsHome(deps, store, folder, name, agent, fill, Boolean(checkpoint))
}

/** How every home in the hidden Bots group is made, a bot's own or one shared with this account: its
 *  surface is its agent's chat, which whoever opens it shows, so making it starts no terminal there. */
export type BotsHomeCreateInput = {
  projectGroupId: string
  name: string
  folderPath: string
  agentLaunchMode: 'structured'
  /** Absent for a shared agent's home: its owner's computer runs it, on an agent not known here. */
  createdWithAgent?: Bot['agent']
}

export function botsHomeCreateInput(
  store: HomeStore,
  botsRoot: string,
  home: { name: string; folderPath: string; agent?: Bot['agent'] }
): BotsHomeCreateInput {
  return {
    projectGroupId: botsProjectGroupId(store, botsRoot),
    name: home.name,
    folderPath: home.folderPath,
    agentLaunchMode: 'structured',
    ...(home.agent ? { createdWithAgent: home.agent } : {})
  }
}

/** Reserves `<bots root>/<slug>` (else `<slug>-2`...) and makes its folder workspace in the
 *  hidden Bots group: a bot's home, or a group's. `fill` writes into the folder first; a failure
 *  removes the freshly reserved folder, which holds nothing of the user's yet. */
export async function makeBotsHome(
  deps: HomeDeps,
  store: HomeStore,
  slug: string,
  name: string,
  agent: Bot['agent'],
  fill: (path: string, folder: string) => Promise<void> = async () => {},
  fixedFolder = false
): Promise<HomeRecord> {
  const botsRoot = deps.botsRoot()
  const fs = containedBotHomeFilesystem(deps.filesystem, botsRoot)
  const folder = await reserveFolder({ filesystem: fs }, botsRoot, slug, fixedFolder)
  const path = botHomeFolder({ folder }, botsRoot)
  try {
    await fill(path, folder)
    const workspace = await deps.createFolderWorkspace(
      botsHomeCreateInput(store, botsRoot, { name, folderPath: path, agent })
    )
    return { folder, folderWorkspaceId: workspace.id }
  } catch (error) {
    await fs.removeTree(path)
    throw error
  }
}

/** The hidden Bots group every bot home lives in, made the first time one is. */
export function botsProjectGroupId(store: HomeStore, botsRoot: string): string {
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
  slug: string,
  fixedFolder: boolean
): Promise<string> {
  for (let suffix = 1; ; suffix++) {
    const folder = suffix === 1 ? slug : `${slug}-${suffix}`
    if (await deps.filesystem.reserveDirectory(botHomeFolder({ folder }, botsRoot))) {
      return folder
    }
    if (fixedFolder) {
      throw new Error('The remote offer home already exists.')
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
  folderWorkspaceId: string | undefined,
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
  if (folderWorkspaceId) {
    await deps.deleteFolderWorkspace(folderWorkspaceId)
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
  { botId, deleteFolder }: BotDeleteParams,
  includePending = false
): Promise<{ deleted: boolean }> {
  await serialize(async () => {
    if (deletingIds.has(botId)) {
      throw new Error('bot_delete_in_progress')
    }
    const store = requireBotStore(deps.getStore())
    const bot = requireStoredBot(store, botId, includePending)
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
      const bot = requireStoredBot(store, botId, includePending)
      const botsRoot = deps.botsRoot()
      const folderPath = botHomeFolder(bot, botsRoot)
      const workspaces = store.getFolderWorkspaces()
      const workspace =
        workspaces.find((entry) => entry.id === bot.folderWorkspaceId) ??
        (includePending && bot.folderWorkspaceId === bot.id
          ? workspaces.find((entry) => !entry.connectionId && entry.folderPath === folderPath)
          : undefined)
      await teardownBotHomeAndWorkspaces(deps, bot, workspace?.id, deleteFolder, {
        skipRetireSessions: true
      })
      store.removeBot(bot)
      await persistBotStore(store)
      await deps.forgetBot?.(bot.id)
      deps.notifyBotsWritten(true)
      return { deleted: true }
    })
  } finally {
    deletingIds.delete(botId)
  }
}
