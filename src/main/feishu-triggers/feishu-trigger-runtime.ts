import type { AutomationService } from '../automations/automation-service'
import { rideAutomationTick } from '../automations/automation-tick-rider'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createFeishuApi } from './feishu-lark-cli'
import { FeishuTriggerChecker } from './feishu-trigger-checker'
import { readFeishuTriggerState, writeFeishuTriggerState } from './feishu-trigger-state'

export function bindFeishuTriggersToAutomations(
  service: Pick<AutomationService, 'onTick' | 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots'>,
  runtime: Pick<OrcaRuntimeService, 'runAutomationForEvent'>
): void {
  rideAutomationTick(
    service,
    new FeishuTriggerChecker({
      automations: () => store.listAutomations(),
      bots: () => store.getBots(),
      api: createFeishuApi,
      runForEvent: (automationId, event) => runtime.runAutomationForEvent(automationId, event),
      readState: readFeishuTriggerState,
      writeState: writeFeishuTriggerState,
      now: Date.now
    })
  )
}
