// A view-only person's page (`bots.sharePage.read`), built field by field from the bot as it is now. Only
// what is named here leaves this computer; a part the owner left off is never read into the answer.
import {
  botLinearWorkspaces,
  botSlackApps,
  botDiscordServers,
  botTeamsCompanies,
  botTelegramBots,
  botLarkApps,
  botMemberSource,
  botPluginAccounts,
  type Bot
} from '#shared/bot-types'
import { BotAvatarColorSchema } from '#shared/bots/avatars/bot-avatar-color'
import { BotStoredOutfitSchema } from '#shared/bots/avatars/bot-avatar-outfit'
import {
  BOT_SHARE_PAGE_DONE_DAYS,
  BOT_SHARE_PAGE_LIST_MAX,
  BOT_SHARE_PAGE_SERVICES,
  BotSharePageSchema,
  type BotSharePage,
  type BotSharePageService,
  type BotSharePageStatus
} from '#shared/bots/sharing/bot-share-page'
import { viewOnlyText } from '#shared/bots/sharing/bot-view-only-text'
import { readBotSoul, sharedBotPurpose } from '../../connector-cloud/connector-bot-purposes'
import { getOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'

const DAY_MS = 24 * 60 * 60 * 1000
const OPEN_STATUSES = ['working', 'waiting', 'needs_you'] as const

type BotSharePageFacts = {
  /** SOUL.md's text, or null when it can't be read. */
  soul: string | null
  ownerName: string | null
  counts: Partial<Record<BotSharePageStatus, number>>
  items: readonly { title: string; status: BotSharePageStatus }[]
  automations: readonly string[]
}

/** A person's name, or null when the service gave none but their email or id, or it looks like a secret. */
function pagePersonName(name: string | null | undefined, id?: string): string | null {
  const named = name?.trim()
  return named && named !== id && viewOnlyText(named) === named ? named : null
}

function connectedServices(bot: Bot): BotSharePageService[] {
  const on: Record<BotSharePageService, boolean> = {
    slack: botSlackApps(bot).length > 0,
    github: bot.github !== null,
    linear: botLinearWorkspaces(bot).length > 0,
    discord: botDiscordServers(bot).length > 0,
    teams: botTeamsCompanies(bot).length > 0,
    telegram: botTelegramBots(bot).length > 0,
    lark: botLarkApps(bot).length > 0,
    // This computer's Messages, not a link the bot carries.
    imessage: false,
    plugin: botPluginAccounts(bot).length > 0,
    google: bot.google === true
  }
  return BOT_SHARE_PAGE_SERVICES.filter((service) => on[service])
}

/** The page from the bot as saved. What `bot.sharePage` doesn't turn on is left out here, whatever `facts`
 *  holds, and the schema drops any field it doesn't name. */
export function botSharePageOf(bot: Bot, facts: BotSharePageFacts): BotSharePage {
  const shows = bot.sharePage
  const color = BotAvatarColorSchema.safeParse(bot.avatarColor).data
  const outfit = BotStoredOutfitSchema.safeParse(bot.avatarOutfit).data
  const { working = 0, waiting = 0, needs_you = 0, done = 0 } = facts.counts
  const page: BotSharePage = {
    name: viewOnlyText(bot.name),
    avatar: bot.avatar ?? null,
    ...(color ? { avatarColor: color } : {}),
    ...(outfit ? { avatarOutfit: outfit } : {}),
    purpose: sharedBotPurpose(facts.soul, true) ?? null,
    ownerName: pagePersonName(facts.ownerName),
    paused: bot.paused,
    counts: { working, waiting, needs_you, done },
    ...(shows?.itemTitles === true
      ? {
          itemTitles: facts.items
            .slice(0, BOT_SHARE_PAGE_LIST_MAX)
            .map(({ title, status }) => ({ title: viewOnlyText(title), status }))
        }
      : {}),
    ...(shows?.automations === true
      ? { automations: facts.automations.slice(0, BOT_SHARE_PAGE_LIST_MAX).map(viewOnlyText) }
      : {}),
    ...(shows?.access === true
      ? {
          access: {
            services: connectedServices(bot),
            ...(bot.permissionMode ? { permissionMode: bot.permissionMode } : {}),
            whoCanAsk: [
              ...new Set(
                bot.members.flatMap(
                  (member) =>
                    pagePersonName(
                      member.name,
                      // A GitHub login is both.
                      botMemberSource(member) === 'github' ? undefined : member.id
                    ) ?? []
                )
              )
            ]
          }
        }
      : {})
  }
  return BotSharePageSchema.parse(page)
}

async function readItems(
  runtime: OrcaRuntimeService,
  botId: string,
  withTitles: boolean
): Promise<Pick<BotSharePageFacts, 'counts' | 'items'>> {
  const store = await runtime.parts.bots.botItems.existingStore()
  if (!store) {
    return { counts: {}, items: [] }
  }
  const [open, done] = await Promise.all([
    store.list({
      botId,
      statuses: OPEN_STATUSES,
      limit: withTitles ? BOT_SHARE_PAGE_LIST_MAX : 1
    }),
    store.list({
      botId,
      statuses: ['done'],
      closedSince: Date.now() - BOT_SHARE_PAGE_DONE_DAYS * DAY_MS,
      limit: 1
    })
  ])
  return {
    counts: { ...open.counts, done: done.counts.done ?? 0 },
    items: withTitles
      ? open.items.flatMap(({ title, status }) => {
          const shown = OPEN_STATUSES.find((entry) => entry === status)
          return shown ? [{ title, status: shown }] : []
        })
      : []
  }
}

/** The page of the bot `scope` is shared; refused unless they are view-only on it, now and once read. */
export async function readBotSharePage(
  runtime: OrcaRuntimeService,
  scope: Pick<BotShareCallerScope, 'botId' | 'accountId'>
): Promise<BotSharePage> {
  const { records } = runtime.parts.bots
  const viewed = (): Bot => {
    const bot = records.list().find((entry) => entry.id === scope.botId)
    if (!bot || records.shareRoles.accessOf(scope) !== 'view') {
      throw new Error('bot_not_found')
    }
    return bot
  }
  const before = viewed()
  const [soul, items] = await Promise.all([
    readBotSoul(before),
    readItems(runtime, scope.botId, before.sharePage?.itemTitles === true)
  ])
  const automations = runtime.parts.commands.automations
    .listForScope()
    .automations.filter(({ enabled, bot }) => enabled && bot?.botId === scope.botId)
    .map(({ name }) => name)
  const account = getOrcaServerSignIn()?.status()
  // Read again: a part turned off, or the person removed, while the reads ran.
  return botSharePageOf(viewed(), {
    ...items,
    soul,
    automations,
    ownerName: account?.state === 'signed-in' ? (account.displayName ?? null) : null
  })
}
