import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogAdmission } from './agent-model-catalog-admission'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import type {
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe
} from './agent-model-catalog-discovery'
import type { AgentModelCatalogListModels } from './agent-model-catalog-lister'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import type { AgentModelCatalogStore } from './agent-model-catalog-store'
import { AgentModelCatalogListingStoppedError } from './agent-model-catalog-failures'

export function scopedAgentModelCatalogLister(input: {
  legacy?: boolean
  signal: AbortSignal
  resolved: AgentModelCatalogResolvedProbe | undefined
  probe: AgentModelCatalogProbe | undefined
  probeHome: AgentSessionAccountHome | null
  workspacePath: string | undefined
}): AgentModelCatalogListModels {
  const { resolved, probe, probeHome, workspacePath } = input
  return async (selectedModels, operation, publish) => {
    const signal = operation.signal
      ? AbortSignal.any([input.signal, operation.signal])
      : input.signal
    try {
      // A slot that frees as the budget ends never starts the queued listing.
      if (operation.current?.() === false) {
        throw new AgentModelCatalogListingStoppedError('listing budget ended')
      }
      if (resolved) {
        return await resolved.run(signal, operation, selectedModels, publish)
      }
      if (!probe || !probeHome) {
        throw new AgentModelCatalogListingStoppedError('catalog scope unavailable')
      }
      return await probe(probeHome, {
        signal,
        workspacePath,
        ...(selectedModels ? { selectedModels } : {}),
        operation,
        publish
      })
    } catch (error) {
      throw input.signal.aborted
        ? new AgentModelCatalogListingStoppedError(String(error))
        : operation.signal?.aborted
          ? operation.signal.reason
          : error
    }
  }
}

export function createRefreshListingRegistrar(input: {
  agent: string
  fingerprint: string
  legacy?: boolean
  lifetime: AbortSignal
  resolved: AgentModelCatalogResolvedProbe | undefined
  probe: AgentModelCatalogProbe
  probeHome: AgentSessionAccountHome
  workspacePath: string | undefined
  store: AgentModelCatalogStore
  admission: AgentModelCatalogAdmission
  tasks: Set<Promise<unknown>>
  holders: ReadonlySet<AbortSignal>
  targets: ReadonlySet<string>
  active: () => boolean
}): {
  register: (holder?: AbortSignal) => void
  demand: (model: string) => void
  completion: () => Promise<AgentModelCatalogEntry | null> | undefined
} {
  const { agent, fingerprint, lifetime, store, admission, tasks, holders, targets, active } = input
  const accountAdmission = admission.forAccount(
    agentModelCatalogFingerprint({ agent, accountHome: input.probeHome, wslDistro: null })
  )
  const lister = scopedAgentModelCatalogLister({
    legacy: input.legacy,
    signal: lifetime,
    resolved: input.resolved,
    probe: input.probe,
    probeHome: input.probeHome,
    workspacePath: input.workspacePath
  })
  let completion: Promise<AgentModelCatalogEntry | null> | undefined
  const attach = (holder: AbortSignal) => {
    if (holder.aborted || !active()) {
      return
    }
    completion = store.refresh(
      fingerprint,
      agent,
      (selected, owner: StructuredAgentResolutionOperation, publish) => {
        const task = lister(selected, owner, publish)
        tasks.add(task)
        void task.finally(() => tasks.delete(task)).catch(() => {})
        return task
      },
      { signal: holder, lifetime, admission: accountAdmission }
    )
  }
  const register = (holder?: AbortSignal) => {
    if (!active()) {
      return
    }
    if (store.isListing(fingerprint)) {
      if (holder) {
        attach(holder)
      } else {
        for (const live of holders) {
          attach(live)
        }
      }
    } else if (
      store.probeDue(fingerprint) ||
      [...targets].some((model) => store.efforts.due(fingerprint, model))
    ) {
      for (const live of holders) {
        attach(live)
      }
      for (const model of targets) {
        store.efforts.demand(fingerprint, model)
      }
    }
  }
  const demand = (model: string) => {
    if (!store.isListing(fingerprint)) {
      register()
    } else {
      store.efforts.demand(fingerprint, model)
    }
  }
  return { register, demand, completion: () => completion }
}
