// The owner's projects for the Project and Skills pickers of a bot shared with this person, whose own
// lists leave them out.
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BOTS_SHARE_PROJECTS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { botProjectIds, type Bot } from '#shared/bot-types'
import type { BotProjectChoices } from '#shared/bots/workspaces/bot-project-choices'
import {
  createBotHostRead,
  useBotHostRead,
  type BotHostReadState
} from '../hosts/use-bot-host-read'
import { useBotHostReadPending, useBotHostReadState } from '../hosts/use-bot-host-read-state'

const NONE: BotProjectChoices = { projects: [], repos: [] }

// One read for every row and page; a change to the bot may be another project, with its own secrets.
const choicesRead = createBotHostRead(
  'bots.projectChoices',
  (choices: BotProjectChoices) => choices,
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
): (BotProjectChoices & { state: BotHostReadState; retry: () => void }) | null {
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const open = useBotProjectsOpen(bot)
  const offline = useBotHostOffline(bot.hostId)
  // None while its host is away, so it reads again once the host is back.
  const reading = shared && open && !offline ? bot : null
  const value = useBotHostRead(choicesRead, reading)
  const { state, refreshFailed, landed, retry } = useBotHostReadState(choicesRead, reading)
  const pending = useBotHostReadPending(choicesRead, reading)
  if (!shared) {
    return null
  }
  const kept = value ?? (offline ? choicesRead.snapshot(botRefKey(bot)) : null)
  // The bot may have a project newer than the last read.
  const unread = botProjectIds(bot).some(
    (id) => !kept?.projects.some((project) => project.id === id)
  )
  const waits = !kept || (unread && (offline || pending || !landed))
  return {
    ...(kept ?? NONE),
    state: refreshFailed || state === 'failed' ? 'failed' : waits ? 'loading' : 'ready',
    retry
  }
}
