import type { OrcaCaller, OrcaRole } from '../orca-adapter/types'

export type SlackMemberBinding = {
  readonly teamId: string
  readonly slackUserId: string
  readonly orgId: string
  readonly memberId: string
  readonly role: Exclude<OrcaRole, 'anonymous'>
}

/**
 * Strict deny-by-default Slack member map.
 * Any unmapped Slack user resolves to role="anonymous" and is rejected by OrcaAdapter RBAC.
 */
export class SlackMemberMap {
  private readonly bindings = new Map<string, SlackMemberBinding>()

  constructor(initial: readonly SlackMemberBinding[] = []) {
    for (const binding of initial) {
      this.register(binding)
    }
  }

  register(binding: SlackMemberBinding): void {
    const key = `${binding.teamId}:${binding.slackUserId}`
    this.bindings.set(key, binding)
  }

  resolveCaller(teamId: string, slackUserId: string, fallbackOrgId: string): OrcaCaller {
    const key = `${teamId}:${slackUserId}`
    const match = this.bindings.get(key)
    if (!match) {
      return {
        memberId: `unmapped:${teamId}:${slackUserId}`,
        orgId: fallbackOrgId,
        role: 'anonymous',
        source: 'slack'
      }
    }
    return {
      memberId: match.memberId,
      orgId: match.orgId,
      role: match.role,
      source: 'slack'
    }
  }
}
