// Record only target_removed refusals; stale caller fences should not add run-history rows.

import type {
  AutomationRun,
  AutomationRunStarter
} from '../../../shared/automations/history/automation-run'
import {
  AUTOMATION_OWNER_CONFLICT_CODES,
  AutomationOwnerConflictError
} from '../../../shared/automations/ownership/automation-owner-conflict'
import { assertWslMoveAutomationRunsHere } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations'

type RefusableAutomationService = {
  runNow: (automationId: string, startedBy?: AutomationRunStarter) => Promise<AutomationRun>
  recordRefusedRun: (automationId: string) => void | Promise<void>
}

export async function runAutomationNowFenced(input: {
  fence: () => void
  service: RefusableAutomationService
  automationId: string
  startedBy?: AutomationRunStarter
}): Promise<AutomationRun> {
  try {
    input.fence()
  } catch (error) {
    if (
      error instanceof AutomationOwnerConflictError &&
      error.code === AUTOMATION_OWNER_CONFLICT_CODES.targetRemoved
    ) {
      await input.service.recordRefusedRun(input.automationId)
    }
    throw error
  }
  assertWslMoveAutomationRunsHere(input.automationId)
  return await input.service.runNow(input.automationId, input.startedBy)
}
