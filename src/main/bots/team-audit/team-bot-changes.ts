// What a change to who has a team's bot reads as in that team's audit log: ids, levels and counts alone.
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
      'entries_lost'
    ]),
    /** The account that did it; absent where only Orca did. */
    actor: personId().optional(),
    person: personId().optional(),
    byEmail: z.literal(true).optional(),
    level: z.enum(BOT_SHARE_LEVELS).optional(),
    count: z.number().int().nonnegative().max(MAX_COUNT).optional()
  })
)
type TeamBotEvent = z.infer<typeof TeamBotEventSchema>

type Change = Omit<TeamBotEvent, 'id' | 'at'>

export function teamBotEvent(change: Change, at: number): TeamBotEvent {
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

/** `actor`: whose call saved the list; undefined for what Orca saved by itself. */
export function shareListChanges(
  before: readonly BotShare[],
  after: readonly BotShare[],
  actor: string | undefined
): Change[] {
  const by = actor === undefined ? {} : { actor }
  const accountIn = (shares: readonly BotShare[], accountId: string) =>
    shares.some((share) => share.kind === 'account' && share.accountId === accountId)
  const changes: Change[] = []
  for (const share of after) {
    const had = before.find(({ shareId }) => shareId === share.shareId)
    const level = levelOf(share)
    if (!had) {
      if (share.kind === 'invite') {
        changes.push({ action: 'access_given', ...by, byEmail: true, level })
      } else if (actor && (botShareOwnLevel(share) || accountIn(before, share.accountId))) {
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
        actor &&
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
      if (actor) {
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

function answers(had: BotShare, share: BotShare): Change[] {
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

/** The team switched on, off or to another one, each side told to the team it is about. */
export function teamSwitchChanges(
  before: BotTeam | undefined,
  after: BotTeam | null,
  shares: readonly BotShare[],
  actor: string | undefined
): { team: BotTeam; change: Change }[] {
  const by = actor === undefined ? {} : { actor }
  const had = shares.filter((share) => share.kind === 'account' && share.declinedAt === undefined)
  return [
    ...(before
      ? [
          {
            team: before,
            change: {
              action: 'unshared_with_team' as const,
              // It ends by itself once its owner has left the team.
              ...(actor === undefined && before.notOnItSince !== undefined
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
