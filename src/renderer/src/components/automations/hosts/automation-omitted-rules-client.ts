import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { callAuthority, ownerPrecondition } from './automation-scoped-list-client'

/** Rules the host can't register with Orca Cloud; an older host doesn't say, so none. */
export async function readOmittedRuleIds(
  owner: AutomationOwnerRef,
  automationId: string
): Promise<readonly string[]> {
  const result = await callAuthority<{ omittedTriggerIds?: Record<string, string[]> }>(
    owner.authority,
    'automation.show',
    { id: automationId, expectedOwner: ownerPrecondition(owner) }
  )
  return result.omittedTriggerIds?.[automationId] ?? []
}
