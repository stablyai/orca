// Who holds each capability on a cloud bot, as the server's evaluator lists them in
// `effective.holders` (explicit grants, then implied holders). Before a server sends it, only the
// explicit grants show: the client never derives implied holders itself.
import * as z from 'zod'
import type { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { CLOUD_BOT_CAPABILITIES } from '../../../../shared/cloud-bots/cloud-bots-wire-primitives'

export type CloudBotCapability = (typeof CLOUD_BOT_CAPABILITIES)[number]

export type CloudBotHolder =
  | { kind: 'team' }
  | { kind: 'admins' }
  | { kind: 'user'; userId: string; name: string | null }
  /** The member who asked for a run, for that run only. */
  | { kind: 'requester' }

export type CloudBotHolders = { explicit: CloudBotHolder[]; implicit: CloudBotHolder[] }

// Read side of C1 `effective.holders` (EffectiveHolder); loose, so a newer server adds freely.
const EffectiveHolders = z.record(
  z.string(),
  z.array(
    z.looseObject({
      kind: z.string(),
      ref: z.string().optional(),
      userId: z.string().optional(),
      implicit: z.boolean()
    })
  )
)

type Bot = Pick<GetBotResponse, 'grants' | 'effective' | 'agentLogin'>

function holderKey(holder: CloudBotHolder): string {
  return holder.kind === 'user' ? `user:${holder.userId}` : holder.kind
}

function nameOf(bot: Bot, userId: string): string | null {
  const granted = bot.grants.find(
    (grant) => grant.principal.kind === 'user' && grant.principal.ref === userId && grant.name
  )
  if (granted?.name) {
    return granted.name
  }
  const holder = bot.agentLogin?.holder
  return holder?.userId === userId ? holder.name : null
}

function holderOf(
  bot: Bot,
  entry: { kind: string; ref?: string; userId?: string }
): CloudBotHolder | null {
  switch (entry.kind) {
    case 'org_role':
      return entry.ref === 'member' ? { kind: 'team' } : { kind: 'admins' }
    case 'user': {
      const userId = entry.userId ?? entry.ref
      return userId ? { kind: 'user', userId, name: nameOf(bot, userId) } : null
    }
    case 'requester':
      return { kind: 'requester' }
    default:
      return null
  }
}

function emptyHolders(): Record<CloudBotCapability, CloudBotHolders> {
  return {
    ask: { explicit: [], implicit: [] },
    inspect: { explicit: [], implicit: [] },
    operate: { explicit: [], implicit: [] },
    approve: { explicit: [], implicit: [] },
    merge: { explicit: [], implicit: [] },
    configure: { explicit: [], implicit: [] }
  }
}

export function cloudBotHolders(bot: Bot): Record<CloudBotCapability, CloudBotHolders> {
  const out = emptyHolders()
  const listed = EffectiveHolders.safeParse(bot.effective.holders)
  for (const capability of CLOUD_BOT_CAPABILITIES) {
    const entries = listed.success
      ? (listed.data[capability] ?? [])
      : bot.grants
          .filter((grant) => grant.capability === capability)
          .map((grant) => ({ ...grant.principal, implicit: false }))
    const seen = new Set<string>()
    for (const entry of entries) {
      const holder = holderOf(bot, entry)
      if (!holder || seen.has(holderKey(holder))) {
        continue
      }
      seen.add(holderKey(holder))
      out[capability][entry.implicit ? 'implicit' : 'explicit'].push(holder)
    }
    // Every holder is a team member, so everyone on the team says it all.
    const { explicit, implicit } = out[capability]
    if (explicit.some((holder) => holder.kind === 'team')) {
      out[capability] = { explicit: [{ kind: 'team' }], implicit: [] }
    } else if (implicit.some((holder) => holder.kind === 'team')) {
      out[capability] = { explicit, implicit: [{ kind: 'team' }] }
    }
  }
  return out
}
