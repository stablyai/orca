import type { AgentModelCatalogRunningAccountDeps } from '../../../native-chat/agent-model-catalog/agent-model-catalog-running-account'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { AgentModelCatalogProbe } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type {
  AgentModelCatalogService,
  AgentModelCatalogServiceDeps
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import {
  agentReadsProjectModelConfig,
  workspaceMayOverrideDefaultModel
} from '../../../native-chat/agent-model-catalog/agent-project-model-override'
import { isEndpointProfileAgent } from '#shared/endpoint-profiles/endpoint-profile-types'
import { endpointProfileModelCatalogProbe } from './endpoint-profile-model-catalog-probe'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type {
  StructuredAgentModelCatalogContext,
  StructuredAgentRuntimeRegistration
} from '../installation/structured-agent-runtime-registration-types'
import type { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata,
  structuredAgentRuntimeMetadataList
} from '../installation/structured-agent-runtime-metadata'
import { onCustomAcpAgentsChanged } from '../../../acp/launch/custom-acp-launch-registry'

// The store is process-global; hydrate it from disk at most once per process.
let persistenceAttached: Promise<void> | null = null

export async function attachAgentModelCatalogPersistenceOnce(
  stateDirectory: string
): Promise<void> {
  persistenceAttached ??=
    import('../../../native-chat/agent-model-catalog/agent-model-catalog-persistence')
      .then(({ createAgentModelCatalogFilePersistence }) =>
        agentModelCatalogStore.attachPersistence(
          createAgentModelCatalogFilePersistence(stateDirectory)
        )
      )
      .catch(() => {})
  await persistenceAttached
}

type CatalogRegistration = Pick<StructuredAgentRuntimeRegistration, 'definition' | 'modelCatalog'>

/** What the catalog service learns from the registration list, the only agent roster. */
export function registeredModelCatalogDiscovery(
  registrations: readonly CatalogRegistration[],
  context: StructuredAgentModelCatalogContext
): {
  probes: Record<string, AgentModelCatalogProbe>
  listingNamesConfiguredModel: Set<string>
  listsInChatFolder: Set<string>
  listsOnDemand: Set<string>
} {
  const probes: Record<string, AgentModelCatalogProbe> = {}
  const listingNamesConfiguredModel = new Set<string>()
  const listsInChatFolder = new Set<string>()
  const listsOnDemand = new Set<string>()
  for (const registration of registrations) {
    const { agent } = registration.definition
    const discovery = registration.modelCatalog(context)
    if (discovery.kind === 'probe') {
      probes[agent] = isEndpointProfileAgent(agent)
        ? endpointProfileModelCatalogProbe(discovery.probe, agent, () =>
            context.deps.resolveAgentCommandSettings?.()
          )
        : discovery.probe
      if (discovery.listingNamesConfiguredModel) {
        listingNamesConfiguredModel.add(agent)
      }
      if (discovery.listsInChatFolder) {
        listsInChatFolder.add(agent)
      }
      if (discovery.listsOnDemand) {
        listsOnDemand.add(agent)
      }
    }
  }
  return { probes, listingNamesConfiguredModel, listsInChatFolder, listsOnDemand }
}

type SessionAccess = {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'getConversation' | 'listConversations'>
  host: StructuredAgentSessionHost
}

export type CatalogOwner = {
  environment: StructuredAgentModelCatalogContext['environment']
  modelCatalog?: AgentModelCatalogService
  attach: (access: SessionAccess) => () => void
  stop: () => Promise<void>
}
let ownerSlot: { pending: Promise<CatalogOwner>; retired: boolean } | null = null

/** Catalog demand and legitimate host installation share one generation, without opening a journal. */
export function ensureStructuredAgentModelCatalogOwner(
  deps: StructuredAgentModelCatalogContext['deps']
): Promise<CatalogOwner> {
  if (ownerSlot) {
    return ownerSlot.pending
  }
  const slot = { pending: constructCatalogOwner(deps), retired: false }
  ownerSlot = slot
  slot.pending = slot.pending
    .then(async (owner) => {
      if (slot.retired) {
        await owner.stop()
        throw new Error('catalog runtime stopped during construction')
      }
      return owner
    })
    .catch((error) => {
      if (ownerSlot === slot) {
        ownerSlot = null
      }
      throw error
    })
  return slot.pending
}

async function constructCatalogOwner(
  deps: StructuredAgentModelCatalogContext['deps']
): Promise<CatalogOwner> {
  await attachAgentModelCatalogPersistenceOnce(deps.stateDirectory)
  const environment = createStructuredAgentEnvironmentResolvers(deps)
  const builtInAgents = new Set(
    STRUCTURED_AGENT_RUNTIME_METADATA.map(({ definition }) => definition.agent)
  )
  let unbind = environment.bindCatalogSources(
    structuredAgentRuntimeMetadataList().map(({ definition }) => definition.agent)
  )
  let access: SessionAccess | null = null
  let stopped = false
  let stopCustomWatch: (() => void) | undefined
  try {
    const agents: Pick<StructuredAgentRegistry, 'definition'> = {
      definition: (agent) => structuredAgentRuntimeMetadata(agent)?.definition ?? null
    }
    const discovery = registeredModelCatalogDiscovery(structuredAgentRuntimeMetadataList(), {
      deps,
      environment
    })
    const syncCustomDiscovery = (): void => {
      unbind()
      const currentList = structuredAgentRuntimeMetadataList()
      unbind = environment.bindCatalogSources(currentList.map(({ definition }) => definition.agent))
      for (const agent of Object.keys(discovery.probes)) {
        if (!builtInAgents.has(agent)) {
          delete discovery.probes[agent]
          discovery.listingNamesConfiguredModel.delete(agent)
          discovery.listsInChatFolder.delete(agent)
          discovery.listsOnDemand.delete(agent)
        }
      }
      for (const registration of currentList) {
        const { agent } = registration.definition
        if (builtInAgents.has(agent)) {
          continue
        }
        const entry = registration.modelCatalog({ deps, environment })
        if (entry.kind === 'probe') {
          discovery.probes[agent] = entry.probe
          if (entry.listingNamesConfiguredModel) {
            discovery.listingNamesConfiguredModel.add(agent)
          }
          if (entry.listsInChatFolder) {
            discovery.listsInChatFolder.add(agent)
          }
          if (entry.listsOnDemand) {
            discovery.listsOnDemand.add(agent)
          }
        }
      }
    }
    stopCustomWatch = onCustomAcpAgentsChanged(syncCustomDiscovery)
    const modelCatalog = deps.resolveAgentAccountHome
      ? await (async () => {
          const [
            { createAgentModelCatalogService },
            { agentDrivesSession },
            { chatPassiveReadFolder }
          ] = await Promise.all([
            import('../../../native-chat/agent-model-catalog/agent-model-catalog-service'),
            import('../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'),
            import('../records/agent-session-passive-read-folder')
          ])
          return createAgentModelCatalogService({
            store: agentModelCatalogStore,
            getConversation: (id) => access?.store.getConversation(id) ?? undefined,
            getRecord: (id) => access?.store.getRecord(id) ?? undefined,
            drivesRecord: (record) => agentDrivesSession(agents, record),
            resolveAccountHome: deps.resolveAgentAccountHome!,
            ...structuredAgentModelCatalogAccountReads(() => access?.host ?? null),
            recordWorkspacePath: (record) =>
              chatPassiveReadFolder(record, deps.resolveWorkspacePath).catch(() => null),
            agentReadsProjectModelConfig,
            workspaceMayOverrideDefaultModel,
            hasChatRecords: (agent) =>
              (access?.store.listConversations() ?? []).some((record) => record.provider === agent),
            ...discovery
          })
        })()
      : undefined
    return {
      environment,
      modelCatalog,
      attach(next) {
        if (stopped) {
          throw new Error('catalog runtime stopped before host attachment')
        }
        access = next
        return () => {
          if (access === next) {
            access = null
          }
        }
      },
      async stop() {
        stopped = true
        access = null
        stopCustomWatch?.()
        unbind()
        await modelCatalog?.stop()
      }
    }
  } catch (error) {
    stopCustomWatch?.()
    unbind()
    throw error
  }
}

/** Clear authority before waiting so late initialization cannot resurrect this generation. */
export async function stopStructuredAgentModelCatalogOwner(): Promise<void> {
  const slot = ownerSlot
  ownerSlot = null
  if (slot) {
    slot.retired = true
    const owner = await slot.pending.catch(() => null)
    await owner?.stop()
  }
}

/** Capture the constructing runtime's host lazily; global installation is a separate lifetime. */
export function structuredAgentModelCatalogAccountReads(
  readHost: () => {
    reads: Pick<StructuredAgentSessionHost['reads'], 'childAccountHome'>
  } | null
): Pick<AgentModelCatalogRunningAccountDeps, 'liveAccountHome'> {
  return {
    liveAccountHome: (id) => readHost()?.reads.childAccountHome(id)
  }
}

/** Relevant settings warm an existing owner; they never construct one or expand the used-agent policy. */
export function prewarmStructuredAgentModelCatalogs(): void {
  void ownerSlot?.pending.then((owner) => owner.modelCatalog?.prewarm()).catch(() => {})
}

// Re-exported so the runtime deps type can reference the resolver shape without
// importing the service module directly.
export type RuntimeAgentAccountHomeResolver = AgentModelCatalogServiceDeps['resolveAccountHome']
