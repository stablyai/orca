// The owner's projects for the Project and Skills pickers of a bot shared with this person, whose own
// lists leave them out.
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { BOTS_SHARE_PROJECTS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import type { BotProjectChoices } from '#shared/bots/workspaces/bot-project-choices'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  createBotHostRead,
  useBotHostRead,
  type BotHostReadState
} from '../hosts/use-bot-host-read'
import { useBotHostReadState } from '../hosts/use-bot-host-read-state'

type SharedBotProjects = { projects: readonly Project[]; repos: readonly Repo[] }

const NONE: SharedBotProjects = { projects: [], repos: [] }

// One read for every row and page; a change to the bot may be another project, with its own secrets.
const choicesRead = createBotHostRead(
  'bots.projectChoices',
  ({ projects, repos }: BotProjectChoices): SharedBotProjects => ({
    projects: projects.map((project) => ({
      ...project,
      sourceRepoIds: [],
      createdAt: 0,
      updatedAt: 0
    })),
    repos: repos.map((repo) => ({ ...repo, badgeColor: '', addedAt: 0 }))
  }),
  'Failed to read the projects a shared bot can have:',
  ['bot'],
  0,
  true
)

/** Whether this person picks the bot's project and skills: its owner, and full access on a host that takes it. */
export function useBotProjectsOpen(bot: Bot): boolean {
  const access = useBotAccess(bot)
  const hostLets = useBotHostHas(bot.hostId, BOTS_SHARE_PROJECTS_CAPABILITY)
  return access === 'owner' || (access === 'full' && hostLets)
}

/** Null for the owner, whose own lists have them. */
export function useSharedBotProjects(
  bot: Bot
): (SharedBotProjects & { state: BotHostReadState; retry: () => void }) | null {
  const shared = useBotAccess(bot) !== 'owner'
  const open = useBotProjectsOpen(bot)
  const offline = useBotHostOffline(bot.hostId)
  // None while its host is away, so it reads again once the host is back.
  const reading = shared && open && !offline ? bot : null
  const value = useBotHostRead(choicesRead, reading)
  const { state, retry } = useBotHostReadState(choicesRead, reading)
  if (!shared) {
    return null
  }
  const kept = value ?? (offline ? choicesRead.snapshot(botRefKey(bot)) : null)
  return { ...(kept ?? NONE), state: kept ? 'ready' : state, retry }
}
