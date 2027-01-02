// What a change to a team's bot reads as in that team's audit log: ids, levels and counts alone.
import { randomUUID } from 'node:crypto'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BOT_SHARE_LEVELS,
  botShareOwnLevel,
  type BotShareLevel,
  type BotTeam
} from '#shared/bots/sharing/bot-share-role'
import type { BotAccountShare, BotShare } from '#shared/bots/sharing/bot-team-shares'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-client-limits'

export const MAX_COUNT = 100_000
const personId = () => z.string().regex(/^usr_[A-Za-z0-9_-]{1,124}$/)

const TEAM_BOT_APPS = [
  'slack',
  'linear',
  'github',
  'discord',
  'teams',
  'telegram',
  'lark',
  'google',
  'plugin'
] as const
export type TeamBotApp = (typeof TEAM_BOT_APPS)[number]

const TEAM_BOT_SETTINGS = [
  'name',
  'model',
  'paused',
  'resumed',
  'permissions',
  'who_can_ask',
  'project',
  'project_secrets',
  'skills',
  'computer_tools',
  'google_accounts',
  'slack_posts',
  'look_around',
  'tidy_up',
  'items',
  'how_it_works'
] as const
export type TeamBotSetting = (typeof TEAM_BOT_SETTINGS)[number]

// As strict as the server: one line it can't read makes it refuse all it came with.
export const TeamBotEventSchema = lazyZodSchema(() =>
  z.object({
    id: z.uuid(),
    at: z.number().int().positive(),
    action: z.enum([
      'shared_with_team',
      'unshared_with_team',
      'access_given',
      'access_accepted',
      'access_declined',
      'access_removed',
      'access_ended',
      'level_changed',
      'app_connected',
      'app_removed',
      'settings_changed',
      'deleted',
      'soul_changed',
      'memory_changed',
      'request_approved',
      'request_declined',
      'automation_created',
      'automation_changed',
      'automation_deleted',
      'entries_lost'
    ]),
    /** The account that did it; absent where only Orca did. */
    actor: personId().optional(),
    /** An agent, or a command in a terminal: whose word it was is not known. */
    byAgent: z.literal(true).optional(),
    /** The bot itself. */
    byBot: z.literal(true).optional(),
    /** Whom it is about. Of the bot's own doing and of its requests: who asked. */
    person: personId().optional(),
    byEmail: z.literal(true).optional(),
    level: z.enum(BOT_SHARE_LEVELS).optional(),
    count: z.number().int().nonnegative().max(MAX_COUNT).optional(),
    app: z.enum(TEAM_BOT_APPS).optional(),
    settings: z.array(z.enum(TEAM_BOT_SETTINGS)).min(1).optional(),
    file: z.enum(['soul', 'memory']).optional(),
    /** Lines. */
    added: z.number().int().nonnegative().max(MAX_COUNT).optional(),
    removed: z.number().int().nonnegative().max(MAX_COUNT).optional()
  })
)
type TeamBotEvent = z.infer<typeof TeamBotEventSchema>

export type TeamBotChange = Omit<TeamBotEvent, 'id' | 'at'>
/** Whose call saved it; empty for what Orca saved by itself. */
export type TeamBotCaller = Pick<TeamBotEvent, 'actor' | 'byAgent'>

/** Whose call it was, and the team (`BotTeam.key`) that hears of it. */
export type BotAuditCall = { team: string; by: TeamBotCaller }

const isCall = (by: TeamBotCaller): boolean => by.actor !== undefined || by.byAgent === true

export function teamBotEvent(change: TeamBotChange, at: number): TeamBotEvent {
  return { id: randomUUID(), at, ...change }
}

/** A bot's name as the log has it: one that holds a mail address is without it. */
export const nameForLog = (name: string): string =>
  name
    .normalize('NFKC')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CONNECTOR_CLIENT_LIMITS.maxDisplayTextLength)

const levelOf = (share: BotShare): BotShareLevel => botShareOwnLevel(share) ?? 'member'

export function shareListChanges(
  before: readonly BotShare[],
  after: readonly BotShare[],
  by: TeamBotCaller
): TeamBotChange[] {
  const accountIn = (shares: readonly BotShare[], accountId: string) =>
    shares.some((share) => share.kind === 'account' && share.accountId === accountId)
  const changes: TeamBotChange[] = []
  for (const share of after) {
    const had = before.find(({ shareId }) => shareId === share.shareId)
    const level = levelOf(share)
    if (!had) {
      if (share.kind === 'invite') {
        changes.push({ action: 'access_given', ...by, byEmail: true, level })
      } else if (isCall(by) && (botShareOwnLevel(share) || accountIn(before, share.accountId))) {
        // Any other is a person's own answer to their team's offer, which is saved next.
        changes.push({ action: 'access_given', ...by, person: share.accountId, level })
      }
    } else {
      changes.push(...answers(had, share))
      if (levelOf(had) !== level) {
        const whom =
          share.kind === 'account' ? { person: share.accountId } : { byEmail: true as const }
        changes.push({ action: 'level_changed', ...by, ...whom, level })
      } else if (
        isCall(by) &&
        share.kind === had.kind &&
        !botShareOwnLevel(had) &&
        botShareOwnLevel(share)
      ) {
        // A Member through the team alone, who now is one by hand too: that outlasts the team.
        const whom =
          share.kind === 'account' ? { person: share.accountId } : { byEmail: true as const }
        changes.push({ action: 'access_given', ...by, ...whom, level })
      }
    }
  }
  for (const share of before) {
    if (after.some(({ shareId }) => shareId === share.shareId)) {
      continue
    }
    if (share.kind === 'invite') {
      // Gone without a call, it became the share of somebody who is on the list already.
      if (isCall(by)) {
        changes.push({ action: 'access_removed', ...by, byEmail: true })
      }
    } else if (share.declinedAt === undefined && !accountIn(after, share.accountId)) {
      if (botShareOwnLevel(share)) {
        changes.push({ action: 'access_removed', ...by, person: share.accountId })
      } else if (share.acceptedAt !== undefined) {
        // Nobody takes away what the team gives: that ends as the person leaves the team.
        changes.push({ action: 'access_ended', actor: share.accountId })
      }
    }
  }
  return changes
}

function answers(had: BotShare, share: BotShare): TeamBotChange[] {
  const answered = (field: keyof Pick<BotAccountShare, 'acceptedAt' | 'declinedAt'>) =>
    share.kind === 'account' &&
    share[field] !== undefined &&
    (had.kind === 'invite' || had[field] === undefined)
      ? share.accountId
      : undefined
  const accepted = answered('acceptedAt')
  const declined = answered('declinedAt')
  return [
    ...(accepted ? [{ action: 'access_accepted' as const, actor: accepted }] : []),
    ...(declined ? [{ action: 'access_declined' as const, actor: declined }] : [])
  ]
}

/** The team switched on, off or to another one, each side told to the team it is about. `deleted`: it is off
 *  as the bot is gone. */
export function teamSwitchChanges(
  before: BotTeam | undefined,
  after: BotTeam | null,
  shares: readonly BotShare[],
  by: TeamBotCaller,
  deleted: boolean
): { team: BotTeam; change: TeamBotChange }[] {
  const had = shares.filter((share) => share.kind === 'account' && share.declinedAt === undefined)
  return [
    ...(before
      ? [
          {
            team: before,
            change: {
              action: deleted ? ('deleted' as const) : ('unshared_with_team' as const),
              // It ends by itself once its owner has left the team.
              ...(!deleted && !isCall(by) && before.notOnItSince !== undefined
                ? { actor: before.ownerId }
                : by)
            }
          }
        ]
      : []),
    ...(after
      ? [
          {
            team: after,
            change: { action: 'shared_with_team' as const, ...by, count: had.length }
          }
        ]
      : [])
  ]
}
