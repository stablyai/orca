import type { Bot } from '../../shared/bot-types'
import { proposalSoul } from '../../shared/bots/bot-proposal'
import { botTemplate } from '../../shared/bots/bot-templates'
import { templateBotFolderName } from '../../shared/bots/bot-template-view'
import type { BotCreateParams } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { BotControllerDependencies } from './bot-controller'
import type { BotAllocationCheckpoint } from './bot-controller-store'
import { botHomeFolder, isBotsProjectGroup, writeBotHome } from './bot-home'
import { botHomeShareOf, shareBotSoulAndMemory } from './bot-home-share'

export type HomeStore = Required<
  Pick<RuntimeStore, 'getBots' | 'getProjectGroups' | 'createProjectGroup'>
>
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
  // What the owner chose to share from another bot, in place of what the new home was seeded with.
  const share = botHomeShareOf(store.getBots(), input.shareFrom, deps.botsRoot())
  const fill = async (path: string, folder: string): Promise<void> => {
    await writeBotHome(deps.filesystem, path, { ...draft, folder, folderWorkspaceId: '' }, soul)
    if (share) {
      await shareBotSoulAndMemory(deps.filesystem, share, path)
    }
  }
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
