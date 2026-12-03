import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeClientSettingsController } from './runtime-client-settings'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookSettings = Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents'>>

/** Whether a client's settings update must reconcile this host's managed agent hooks. */
export function runtimeClientUpdateTouchesHooks(
  updates: RuntimeClientSettingsUpdate,
  before: HookSettings,
  after: HookSettings
): boolean {
  return (
    // An explicit enable while already enabled is a repair request (`orca agent hooks on`), so a wiped hook config reinstalls.
    updates.agentStatusHooksEnabled === true ||
    (typeof updates.agentStatusHooksEnabled === 'boolean' &&
      (before.agentStatusHooksEnabled !== false) !== updates.agentStatusHooksEnabled) ||
    (updates.disabledTuiAgents !== undefined &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, after.disabledTuiAgents))
  )
}

// Each controller's tail covers its earlier work. Status reads wait for all active tails.
const pendingReconciliations = new Map<RuntimeClientSettingsController, Promise<void>>()

/** Records a client-started hook update; returns it with failures absorbed, for chaining. */
export function trackClientHookReconcile(
  controller: RuntimeClientSettingsController,
  reconciliation: Promise<void>
): Promise<void> {
  const tail = reconciliation
    .catch(() => {})
    .finally(() => {
      if (pendingReconciliations.get(controller) === tail) {
        pendingReconciliations.delete(controller)
      }
    })
  pendingReconciliations.set(controller, tail)
  return tail
}

/** Settles once hook updates already started for client settings have finished. */
export async function whenClientHooksReconciled(): Promise<void> {
  await Promise.all(pendingReconciliations.values())
}
