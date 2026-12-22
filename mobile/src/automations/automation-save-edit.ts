import { toAutomationOwnerPrecondition } from '../../../src/shared/automations/ownership/automation-owner-precondition'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { automationUpdateParams, type AutomationDraft } from './automation-draft'
import { automationUpdateWrite } from './automation-operations'
import { AUTOMATION_OUTCOME_UNKNOWN } from './automation-error'
import type { MobileAutomationRow } from './automation-reply-schema'
import type { AutomationTargets } from './automation-target-inventory'
import type { ScheduleSpreadSnapshotGuard } from './automation-schedule-spread-gate'

const ACTION_OPTIONS = { failWhenDisconnected: true }

/** One edit save: gate and build the params, then send them to the automation's owner. */
export async function saveAutomationEdit(input: {
  client: RpcClient
  editing: MobileAutomationRow
  draft: AutomationDraft
  original: AutomationDraft
  targets: AutomationTargets
  capabilities: readonly string[]
  snapshotGuard?: ScheduleSpreadSnapshotGuard
  isCurrentAuthority?: () => boolean
}) {
  const params = automationUpdateParams(
    input.editing.automation.id,
    input.draft,
    input.original,
    input.targets,
    input.capabilities,
    input.snapshotGuard?.isCurrentSnapshot() ?? true
  )
  await input.snapshotGuard?.assertSnapshotHostCurrent(
    input.client,
    input.draft.skipScheduleSpread === true ||
      (input.draft.skipScheduleSpread === false && input.original.skipScheduleSpread === true)
  )
  if (input.isCurrentAuthority && !input.isCurrentAuthority()) {
    throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
  }
  const result = automationUpdateWrite.interpret(
    await automationUpdateWrite.request(
      input.client,
      {
        ...params,
        expectedOwner: toAutomationOwnerPrecondition(input.editing.item.selector)
      },
      ACTION_OPTIONS
    )
  )
  return {
    automation: result.automation,
    item: params.destination
      ? { automationId: result.automation.id, selector: params.destination.selector }
      : input.editing.item
  }
}
