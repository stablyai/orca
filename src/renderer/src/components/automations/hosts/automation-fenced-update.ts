import type {
  Automation,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type {
  AutomationDestination,
  AutomationOwnerPrecondition
} from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { callAuthority } from './automation-authority-call'
import {
  assertOwnerFencingSupported,
  getConfirmedAutomationRuntimeId,
  prepareAutomationLaunchSetup
} from './automation-capability-probe'
import { toRuntimeAutomationUpdateInput } from './automation-host-client'

/** Share owned/orphan mutation transport and capability probing; only the fence precondition differs. */
export async function updateFenced(
  authority: AutomationAuthorityRef,
  id: string,
  updates: AutomationUpdateInput,
  expectedOwner: AutomationOwnerPrecondition,
  destination?: AutomationDestination,
  currentSkipScheduleSpread?: boolean
): Promise<Automation> {
  await assertOwnerFencingSupported(authority)
  const prepared = await prepareAutomationLaunchSetup(authority, updates, {
    currentSkipScheduleSpread
  })
  const result = await callAuthority<{ automation: Automation }>(
    authority,
    'automation.update',
    {
      id,
      updates: toRuntimeAutomationUpdateInput(prepared),
      expectedOwner,
      destination
    },
    updates.skipScheduleSpread === true ||
      (updates.skipScheduleSpread === false && currentSkipScheduleSpread === true)
      ? getConfirmedAutomationRuntimeId(authority, true)
      : undefined
  )
  return result.automation
}
