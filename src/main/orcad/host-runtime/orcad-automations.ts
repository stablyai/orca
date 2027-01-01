import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationService } from '../../automations/automation-service'
import { requireLoadedBotSubsystems } from '../../runtime/construction/bot-subsystems-slot'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import type { OrcadUsageClients } from './orcad-usage-service'
import { isFinalAutomationRunStatus } from '#shared/automations/history/automation-run'

type AutomationStore = Pick<Store, 'listAutomations' | 'listAutomationRuns'>

let stopScheduler: (() => void) | null = null

export function startOrcadAutomations(
  runtime: OrcaRuntimeService,
  store: Store,
  usage: OrcadUsageClients,
  registerCleanup: (cleanup: () => void) => void,
  allowRemoteHostScheduling: boolean,
  onTelemetryTick?: () => unknown
): AutomationService {
  // Loaded before this host built its runtime.
  const service = requireLoadedBotSubsystems().createRuntimeAutomationService({
    store,
    runtime,
    ...usage,
    allowRemoteHostScheduling,
    ...(onTelemetryTick ? { onTelemetryTick } : {}),
    isHostQuitting: () => isHostShuttingDown() || runtime.parts.window.isFrozenForQuit()
  })
  stopScheduler = () => service.stop()
  // Stop before final profile flush so runs cannot persist afterward.
  registerCleanup(() => service.stop())
  service.start({ waitForWindow: !runtime.parts.window.canOpenRunTerminals() })
  return service
}

export function stopOrcadAutomationScheduler(): void {
  stopScheduler?.()
}

export function orcadHasEnabledAutomation(store: AutomationStore): boolean {
  return store.listAutomations().some((automation) => automation.enabled)
}

export function isOrcadAutomationRunning(store: AutomationStore): boolean {
  return store.listAutomationRuns().some((run) => !isFinalAutomationRunStatus(run.status))
}
