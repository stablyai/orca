// A group can get a new id in its app, such as a Telegram group that grows into a supergroup.
import { botMemberSource, type Bot } from '#shared/bot-types'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'

/** Later ids of groups, in the order they came, each with the group's first id. Who can ask is never
 *  rewritten: without this table a moved group is refused, and nobody else ever gets its rights. */
export type MovedGroups = [id: string, first: string][]

const MOST_MOVES = 5_000

export const firstGroupId = (moved: MovedGroups, id: string): string =>
  moved.find(([later]) => later === id)?.[1] ?? id

/** What the app calls a group today, from any id it had. */
export function groupIdNow(moved: MovedGroups, id: string): string {
  const first = firstGroupId(moved, id)
  return moved.findLast(([, its]) => its === first)?.[0] ?? id
}

/** Every id a group had. */
export function groupIds(moved: MovedGroups, id: string): string[] {
  const first = firstGroupId(moved, id)
  return [first, ...moved.filter(([, its]) => its === first).map(([later]) => later)]
}

/** False when it changes nothing: told again, or from an id that the group has left already. */
export function noteMovedGroup(moved: MovedGroups, from: string, to: string): boolean {
  const isUsed = from === to || moved.some((ids) => ids.includes(to))
  if (isUsed || groupIdNow(moved, from) !== from || moved.length >= MOST_MOVES) {
    return false
  }
  moved.push([to, firstGroupId(moved, from)])
  return true
}

/** The bot with today's ids of the groups on Who can ask, whichever id each was added with. */
export function withGroupIdsNow<T extends Pick<Bot, 'members'>>(
  bot: T,
  source: ConnectorSource,
  movedOf: (workspaceId: string) => MovedGroups
): T {
  const members = bot.members.map((member) =>
    member.kind === 'group' && member.workspaceId && botMemberSource(member) === source
      ? { ...member, id: groupIdNow(movedOf(member.workspaceId), member.id) }
      : member
  )
  return { ...bot, members }
}

/** What was saved, without what `noteMovedGroup` would never have written. */
export function readMovedGroups(raw: unknown, isId: (id: string) => boolean): MovedGroups {
  const moved: MovedGroups = []
  for (const pair of Array.isArray(raw) ? raw : []) {
    const [id, first]: unknown[] = Array.isArray(pair) ? pair : []
    if (typeof id === 'string' && typeof first === 'string' && isId(id) && isId(first)) {
      noteMovedGroup(moved, groupIdNow(moved, first), id)
    }
  }
  return moved
}
