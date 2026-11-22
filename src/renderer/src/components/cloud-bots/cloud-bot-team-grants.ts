// "Everyone on the team" for one capability, as a whole-set grant edit (PUT …/grants is a replace).
// Any grant this client can't read back exactly makes the set read-only, so an edit never drops it.
import { GrantInput, type GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { CloudBotCapability } from './cloud-bot-access-holders'

function isTeamGrant(grant: GrantView, capability: string): boolean {
  return (
    grant.principal.kind === 'org_role' &&
    grant.principal.ref === 'member' &&
    grant.capability === capability
  )
}

export function hasTeamGrant(
  grants: readonly GrantView[],
  capability: CloudBotCapability
): boolean {
  return grants.some((grant) => isTeamGrant(grant, capability))
}

/** The grant set with "everyone on the team" on or off for `capability`; null when not editable. */
export function withTeamGrant(
  grants: readonly GrantView[],
  capability: CloudBotCapability,
  on: boolean
): GrantInput[] | null {
  const kept: GrantInput[] = []
  for (const grant of grants) {
    if (isTeamGrant(grant, capability)) {
      continue
    }
    const input = GrantInput.safeParse({
      principal: { kind: grant.principal.kind, ref: grant.principal.ref },
      capability: grant.capability
    })
    if (!input.success) {
      return null
    }
    kept.push(input.data)
  }
  return on ? [...kept, { principal: { kind: 'org_role', ref: 'member' }, capability }] : kept
}
