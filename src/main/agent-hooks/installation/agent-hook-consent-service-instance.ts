import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookConsentDecision } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type {
  ConsentServiceStore,
  createAgentHookConsentService
} from './agent-hook-consent-service'

type HostStore = Pick<ConsentServiceStore, 'getSettings'> & {
  updateSettings?: ConsentServiceStore['updateSettings']
}
type ConsentService = ReturnType<typeof createAgentHookConsentService>

// One per process: the card's answers and a paired client's queue behind each other.
let instance: Promise<ConsentService> | null = null

/** The process's consent service; the first caller's store backs it (a process has one settings store). */
export function loadAgentHookConsentService(
  store: HostStore,
  options: { shouldHydrateShellPath: boolean }
): Promise<ConsentService> {
  instance ??= import('./agent-hook-consent-service').then((module) =>
    module.createAgentHookConsentService(
      {
        getSettings: () => store.getSettings(),
        updateSettings: (updates, settingsOptions) =>
          store.updateSettings?.(updates, settingsOptions)
      },
      options
    )
  )
  return instance
}

/** A paired client's Install/Remove on this host: the card's install, failure rollback and removal. */
export async function decidePairedClientAgentHooks(
  store: HostStore,
  agent: AgentHookTarget,
  decision: AgentHookConsentDecision,
  undoInstallId?: string
): Promise<AgentHookInstallStatus[]> {
  const service = await loadAgentHookConsentService(store, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return service.decide([agent], decision, undoInstallId)
}
