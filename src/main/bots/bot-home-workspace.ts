import { dirname, join, relative, resolve } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { BOT_IMPORT_REPLY_FILE } from '../../shared/bots/bot-import'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import { proposalSoul } from '../../shared/bots/bot-proposal'
import { botTemplate } from '../../shared/bots/bot-templates'
import { templateBotFolderName } from '../../shared/bots/bot-template-view'
import type { BotCreateParams } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { type commanderBotDefaults, commanderSoul } from './commander-bot'
import { freeBotName } from './bot-free-name'
import { newBotRecord } from './bot-new-record'
import type { BotControllerDependencies, BotOrigin } from './bot-controller'
import type { BotAllocationCheckpoint, BotStore } from './bot-controller-store'
import {
  botHomeFolder,
  botsRootFolder,
  isBotsProjectGroup,
  localBotHomeFilesystem,
  writeBotHome
} from './bot-home'

export type HomeStore = Required<Pick<RuntimeStore, 'getProjectGroups' | 'createProjectGroup'>>
type HomeRecord = { folder: string; folderWorkspaceId: string }
type HomeDeps = Pick<BotControllerDependencies, 'botsRoot' | 'filesystem' | 'createFolderWorkspace'>

async function allocateBotHome(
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
  const soul =
    draft.systemRole === 'commander'
      ? commanderSoul
      : input.seed
        ? proposalSoul(name, input.seed)
        : undefined
  const fill = (path: string, folder: string) =>
    writeBotHome(deps.filesystem, path, { ...draft, folder, folderWorkspaceId: '' }, soul)
  return makeBotsHome(deps, store, folder, name, agent, fill, Boolean(checkpoint))
}

/** The new bot with its home written, not yet saved; run inside the queue. */
export async function createBotWithHome(
  deps: HomeDeps,
  store: BotStore,
  input: BotCreateParams,
  origin: BotOrigin | typeof commanderBotDefaults = {},
  checkpoint?: BotAllocationCheckpoint
): Promise<Bot> {
  const name = freeBotName(store.getBotsIncludingPending?.() ?? store.getBots(), input.name)
  const draft = { ...newBotRecord({ ...input, name }, Date.now()), ...origin }
  const bot = { ...draft, ...(await allocateBotHome(deps, store, draft, input, checkpoint)) }
  const reply = input.importFrom?.reply?.trim()
  if (reply) {
    // The old bot's own words: read as data by the import, never sent as a turn.
    const home = botHomeFolder(bot, deps.botsRoot())
    await deps.filesystem.makeDirectory(join(home, 'import'))
    await deps.filesystem.writeText(join(home, BOT_IMPORT_REPLY_FILE), `${reply}\n`)
  }
  return bot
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
  const folder = await reserveFolder(deps, botsRoot, slug, fixedFolder)
  const path = botHomeFolder({ folder }, botsRoot)
  try {
    await fill(path, folder)
    const workspace = await deps.createFolderWorkspace(
      botsHomeCreateInput(store, botsRoot, { name, folderPath: path, agent })
    )
    return { folder, folderWorkspaceId: workspace.id }
  } catch (error) {
    await deps.filesystem.removeTree(path)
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

/** Resolves `<bots root>/group-<slug>` only when it is a direct child under `botsRoot`. */
export function resolveBotGroupHomeFolder(botsRoot: string, folder: string): string | null {
  if (!folder.startsWith('group-') || /[/\\\0]/.test(folder) || folder === '..') {
    return null
  }
  const root = resolve(botsRoot)
  const target = resolve(root, folder)
  return relative(root, target) === folder &&
    normalizeRuntimePathForComparison(dirname(target)) === normalizeRuntimePathForComparison(root)
    ? target
    : null
}

/** Removes `<bots root>/group-<slug>` on disk after containment, non-bot, and surviving-reference checks. */
export async function removeBotGroupHomeFolder(
  deps: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem' | 'getStore'>,
  folder: string,
  excludeWorkspaceId?: string
): Promise<boolean> {
  const target = resolveBotGroupHomeFolder(deps.botsRoot(), folder)
  const store = target ? (deps.getStore?.() ?? null) : null
  if (
    !target ||
    !store?.getFolderWorkspaces ||
    !store.getRepos ||
    (await deps.filesystem.readText(join(target, 'bot.json'))) !== null
  ) {
    return false
  }
  const isUsed = (p?: string) => (p ? isPathInsideOrEqual(target, p) : false)
  const referenced =
    store
      .getFolderWorkspaces()
      .some((f) => f.id !== excludeWorkspaceId && !f.connectionId && isUsed(f.folderPath)) ||
    store.getRepos().some((r) => !r.connectionId && isUsed(r.path))
  if (referenced) {
    return false
  }
  await deps.filesystem.removeTree(target).catch((error: unknown) => {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  })
  return true
}

/** Removes a group's folder workspace and its `<bots root>/group-<slug>` directory without taking the bot queue. */
export async function removeBotGroupHome(
  runtime: {
    deleteFolderWorkspace: (id: string, options?: { allowBotHome?: boolean }) => Promise<unknown>
    requireStore?: () => RuntimeStore
    getStore?: () => RuntimeStore | null
    botHomeDeps?: Pick<BotControllerDependencies, 'botsRoot' | 'filesystem'> & {
      getStore?: () => RuntimeStore | null
    }
  },
  home: { folderWorkspaceId: string; folder?: string }
): Promise<void> {
  await runtime.deleteFolderWorkspace(home.folderWorkspaceId, { allowBotHome: true })
  if (!home.folder) {
    return
  }
  const d = runtime.botHomeDeps
  const getStore =
    d?.getStore ??
    (() => {
      try {
        return runtime.getStore ? runtime.getStore() : (runtime.requireStore?.() ?? null)
      } catch {
        return null
      }
    })
  const deps = {
    botsRoot: d?.botsRoot ?? botsRootFolder,
    filesystem: d?.filesystem ?? localBotHomeFilesystem,
    getStore
  }
  await removeBotGroupHomeFolder(deps, home.folder, home.folderWorkspaceId).catch((err: unknown) =>
    console.warn('[bot-groups] could not remove group home folder', err)
  )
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
