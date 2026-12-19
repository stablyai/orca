/**
 * A moved project's automations the WSL host confirmed holding: the copies here stay, disabled,
 * only for undo and a later prune, so no list shows them and none starts. Unconfirmed copies stay
 * listed. Reads only the journal the fence already loaded; never asks the host.
 */
import type { AutomationListResult } from '../../../../shared/automations/ownership/automation-list-scope'
import { readableWslMoveFence, WslMoveProjectFencedError } from './wsl-move-scope-guard'

function hostHeldDistro(automationId: string): string | undefined {
  return readableWslMoveFence()?.hostHeldAutomations.get(automationId)
}

export function withoutWslMoveHostHeldAutomations(
  result: AutomationListResult
): AutomationListResult {
  if (!result.automations.some(({ id }) => hostHeldDistro(id))) {
    return result
  }
  return {
    ...result,
    automations: result.automations.filter(({ id }) => !hostHeldDistro(id)),
    items: result.items.filter(({ automationId }) => !hostHeldDistro(automationId))
  }
}

/** The host runs its own copy; this one must never start beside it. */
export function assertWslMoveAutomationRunsHere(automationId: string): void {
  const distro = hostHeldDistro(automationId)
  if (distro) {
    throw new WslMoveProjectFencedError(distro)
  }
}
