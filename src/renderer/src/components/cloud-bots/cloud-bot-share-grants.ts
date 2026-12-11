// A cloud bot's grants as upstream's Teammates list: "everyone on the team" or the people added,
// each able to ask the bot and see its runs. PUT …/grants replaces the whole set, so every edit is
// made on the full set read back, and a grant this client can't send back exactly makes the list
// read-only rather than silently dropping it.
import { GrantInput, type GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'

/** What adding someone gives: ask, and inspect so they can follow the runs they started. */
const TEAMMATE_CAPABILITIES: readonly GrantInput['capability'][] = ['ask', 'inspect']

export type CloudBotTeammate = {
  userId: string
  /** The server's display name for the grant; null when it sent none. */
  name: string | null
}

export type CloudBotSharing = {
  /** Every current team member can ask (an `org_role: member` ask grant). */
  team: boolean
  /** People with a grant of their own, in the order first granted. */
  people: CloudBotTeammate[]
  /** The set as PUT inputs; null when some grant can't be sent back as read. */
  inputs: GrantInput[] | null
}

function isTeamAsk(grant: {
  principal: { kind: string; ref: string }
  capability: string
}): boolean {
  return (
    grant.principal.kind === 'org_role' &&
    grant.principal.ref === 'member' &&
    grant.capability === 'ask'
  )
}

export function cloudBotSharing(grants: readonly GrantView[]): CloudBotSharing {
  const people = new Map<string, CloudBotTeammate>()
  const inputs: GrantInput[] = []
  let roundTrips = true
  for (const grant of grants) {
    const input = GrantInput.safeParse({
      principal: { kind: grant.principal.kind, ref: grant.principal.ref },
      capability: grant.capability
    })
    if (input.success) {
      inputs.push(input.data)
    } else {
      roundTrips = false
    }
    if (grant.principal.kind === 'user') {
      const known = people.get(grant.principal.ref)
      if (!known || (!known.name && grant.name)) {
        people.set(grant.principal.ref, {
          userId: grant.principal.ref,
          name: grant.name ?? known?.name ?? null
        })
      }
    }
  }
  return {
    team: grants.some(isTeamAsk),
    people: [...people.values()],
    inputs: roundTrips ? inputs : null
  }
}

function sameGrant(a: GrantInput, b: GrantInput): boolean {
  return (
    a.capability === b.capability &&
    a.principal.kind === b.principal.kind &&
    a.principal.ref === b.principal.ref
  )
}

function withGrants(inputs: readonly GrantInput[], added: readonly GrantInput[]): GrantInput[] {
  const out = [...inputs]
  for (const grant of added) {
    if (!out.some((kept) => sameGrant(kept, grant))) {
      out.push(grant)
    }
  }
  return out
}

/**
 * Everyone on the team on or off. Off keeps team admins able to ask: admins hold configure
 * implicitly but not ask, so without this an admin could change the bot yet not use it.
 */
export function withTeam(inputs: readonly GrantInput[], on: boolean): GrantInput[] {
  const role = (ref: 'member' | 'admin'): GrantInput[] =>
    TEAMMATE_CAPABILITIES.map((capability): GrantInput => ({
      principal: { kind: 'org_role', ref },
      capability
    }))
  if (on) {
    return withGrants(inputs, role('member'))
  }
  const kept = inputs.filter(
    (grant) =>
      !(
        grant.principal.kind === 'org_role' &&
        grant.principal.ref === 'member' &&
        TEAMMATE_CAPABILITIES.includes(grant.capability)
      )
  )
  return withGrants(kept, role('admin'))
}

/** Adds each person with ask and inspect; anything they already hold stays. */
export function withPeople(
  inputs: readonly GrantInput[],
  userIds: readonly string[]
): GrantInput[] {
  return withGrants(
    inputs,
    userIds.flatMap((ref) =>
      TEAMMATE_CAPABILITIES.map((capability): GrantInput => ({
        principal: { kind: 'user', ref },
        capability
      }))
    )
  )
}

/** Removes a person's own grants, all of them, as upstream's Remove access does. */
export function withoutPerson(inputs: readonly GrantInput[], userId: string): GrantInput[] {
  return inputs.filter(
    (grant) => !(grant.principal.kind === 'user' && grant.principal.ref === userId)
  )
}
