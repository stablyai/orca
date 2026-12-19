// Any ACP Registry agent with a build for this host, installed as Orca's copy and saved as a
// custom ACP agent in this host's settings, so its chats run where it is installed.

import { join } from 'node:path'
import type { ManagedRuntimeInstallState } from '../../../shared/agent-launch/installation/managed-runtime-install'
import {
  CUSTOM_ACP_AGENT_LIMITS,
  normalizeCustomAcpAgents,
  type CustomAcpAgent
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import {
  acpRegistryCustomAgentId,
  acpRegistryLaunchFits,
  type AcpRegistryCatalog,
  type AcpRegistryCatalogAgent,
  type AcpRegistryHostSupport
} from '../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import { ManagedRuntimeInstallation } from '../../node-runtime/managed-runtime-installation'
import type { ManagedRuntime, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { stopStructuredAgentChats } from '../../runtime/agent-session/lifecycle/structured-agent-chat-stop'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  acpRegistryAgent,
  acpRegistryAgents,
  acpRegistryTarget,
  knownAcpRegistryAgent,
  type AcpRegistryAgent
} from './acp-registry-catalog'
import { acpRegistryReleasePin, acpRegistryTargetMember } from './acp-registry-managed-runtime'

type SettingsStore = Pick<RuntimeStore, 'getSettings' | 'updateSettings'>

type Install = {
  installation: ManagedRuntimeInstallation
  runtime: ManagedRuntime
  /** The operation whose outcome the settings already hold. */
  saved: string | null
}

const installs = new Map<string, Install>()

function hostSupport(listing: AcpRegistryAgent): AcpRegistryHostSupport {
  const key = acpRegistryTarget()
  const target = key ? listing.distribution.binary?.[key] : undefined
  if (target) {
    return acpRegistryTargetMember(target) &&
      acpRegistryCustomAgentId(listing.id) &&
      acpRegistryLaunchFits(target.args, target.env)
      ? 'installable'
      : 'unsupported-build'
  }
  return listing.distribution.npx || listing.distribution.uvx ? 'package-runner' : 'no-build'
}

function savedAgents(store: SettingsStore): CustomAcpAgent[] {
  return normalizeCustomAcpAgents(store.getSettings().customAcpAgents)
}

function saveAgents(store: SettingsStore, agents: CustomAcpAgent[]): void {
  if (!store.updateSettings) {
    throw new Error('This host cannot save agents.')
  }
  const { defaultCustomAcpAgent } = store.getSettings()
  const keepsDefault = agents.some(({ id }) => id === defaultCustomAcpAgent)
  store.updateSettings({
    customAcpAgents: agents,
    ...(defaultCustomAcpAgent && !keepsDefault ? { defaultCustomAcpAgent: null } : {})
  })
}

/** Writes the installed release into the agent's settings row, keeping the person's own choices. */
function saveInstalled(store: SettingsStore, registryId: string, install: Install): void {
  const id = acpRegistryCustomAgentId(registryId)
  const pin = install.runtime.pin()
  const listing = knownAcpRegistryAgent(registryId)
  const key = acpRegistryTarget()
  const target = key ? listing?.distribution.binary?.[key] : undefined
  const member = pin && 'executables' in pin ? pin.executables[0] : undefined
  if (!id || !pin || !member || !listing || !target) {
    console.warn(
      `[acp-registry] ${registryId} installed but its listing changed; not saved as an agent`
    )
    return
  }
  const folder = join(install.runtime.root(getProfileUserDataPath()), pin.version)
  const saved = savedAgents(store)
  const existing = saved.find((agent) => agent.id === id)
  if (!existing && saved.length >= CUSTOM_ACP_AGENT_LIMITS.agents) {
    throw new Error(`${registryId} installed but Orca already keeps the most custom agents.`)
  }
  const agent: CustomAcpAgent = {
    ...existing,
    id,
    name: existing?.name ?? (listing.name ?? registryId).slice(0, CUSTOM_ACP_AGENT_LIMITS.name),
    command: join(folder, ...member.split('/')),
    args: [...(target.args ?? [])],
    env: { ...target.env, ...existing?.env },
    registry: { id: registryId, version: pin.version }
  }
  saveAgents(
    store,
    existing ? saved.map((row) => (row.id === id ? agent : row)) : [...saved, agent]
  )
}

function installFor(registryId: string, store: SettingsStore): Install {
  const known = installs.get(registryId)
  if (known) {
    return known
  }
  const agent = acpRegistryCustomAgentId(registryId)
  if (!agent) {
    throw new Error(`Orca can't save ${registryId} as an agent.`)
  }
  const label = knownAcpRegistryAgent(registryId)?.name ?? registryId
  let pin: ManagedRuntimePin | null = null
  const runtime: ManagedRuntime = {
    label,
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'acp-registry', registryId),
    // Read from the registry's own cache, so Update installs the version the catalog lists. Its
    // sha256 (or the one published beside the archive) still vouches for the download.
    pin: () => pin,
    refreshPin: async (signal) => {
      pin = await acpRegistryReleasePin(registryId, label, () => true, signal)
    }
  }
  const installation = new ManagedRuntimeInstallation(agent, runtime, {
    dataDirectory: getProfileUserDataPath(),
    program: 'server',
    findExternal: async () => false,
    // Update is the person's choice here: the catalog offers it.
    updatesEnabled: () => false,
    fence: (work) => stopStructuredAgentChats(agent, label).then(work)
  })
  const install: Install = { installation, runtime, saved: null }
  installation.subscribe(() => {
    void installation
      .status(false)
      .then(({ operation }) => {
        if (operation?.phase !== 'succeeded' || install.saved === operation.id) {
          return
        }
        install.saved = operation.id
        if (operation.kind === 'install') {
          saveInstalled(store, registryId, install)
        } else {
          saveAgents(
            store,
            savedAgents(store).filter((row) => row.id !== agent)
          )
        }
      })
      .catch((error: unknown) => {
        console.warn(`[acp-registry] ${registryId} settings not updated:`, error)
      })
  })
  installs.set(registryId, install)
  return install
}

function catalogAgent(
  listing: AcpRegistryAgent,
  saved: readonly CustomAcpAgent[],
  state: ManagedRuntimeInstallState | null
): AcpRegistryCatalogAgent {
  const row = saved.find((agent) => agent.registry?.id === listing.id)
  const { binary = {}, npx, uvx } = listing.distribution
  return {
    id: listing.id,
    name: listing.name ?? listing.id,
    version: listing.version,
    ...(listing.description && { description: listing.description }),
    ...(listing.repository && { repository: listing.repository }),
    ...(listing.website && { website: listing.website }),
    ...(listing.authors?.length && { authors: listing.authors }),
    ...(listing.license && { license: listing.license }),
    platforms: [...Object.keys(binary), ...(npx ? ['npx'] : []), ...(uvx ? ['uvx'] : [])],
    host: hostSupport(listing),
    installed: row?.registry ? { agent: row.id, version: row.registry.version } : null,
    operation: state?.operation ?? null
  }
}

export async function listAcpRegistryCatalog(
  store: SettingsStore,
  signal?: AbortSignal
): Promise<AcpRegistryCatalog> {
  let error: string | undefined
  const listings = await acpRegistryAgents(signal).catch((failure: unknown) => {
    error = failure instanceof Error ? failure.message : String(failure)
    return []
  })
  const states = await Promise.all(
    listings.map(async (listing) => {
      const install = installs.get(listing.id)
      const state = (await install?.installation.status(false)) ?? null
      const operation = state?.operation
      // Its settings row lands just after the operation ends; until then it reads as still running.
      return state && operation?.phase === 'succeeded' && install?.saved !== operation.id
        ? { ...state, operation: { ...operation, phase: 'verifying' as const } }
        : state
    })
  )
  const saved = savedAgents(store)
  const agents = listings.map((listing, index) =>
    catalogAgent(listing, saved, states[index] ?? null)
  )
  agents.sort((a, b) => a.name.localeCompare(b.name))
  return { hostTarget: acpRegistryTarget(), agents, ...(error && { error }) }
}

/** Installs or updates `registryId` to its listed release; settings change once it lands. */
export async function installAcpRegistryAgent(
  registryId: string,
  store: SettingsStore,
  signal?: AbortSignal
): Promise<AcpRegistryCatalogAgent> {
  const listing = await acpRegistryAgent(registryId, signal)
  if (!listing) {
    throw new Error(`${registryId} is not in the ACP Registry.`)
  }
  if (hostSupport(listing) !== 'installable') {
    throw new Error(`${listing.name ?? registryId} has no build Orca can install on this host.`)
  }
  const saved = savedAgents(store)
  const id = acpRegistryCustomAgentId(registryId)
  if (!saved.some((agent) => agent.id === id) && saved.length >= CUSTOM_ACP_AGENT_LIMITS.agents) {
    throw new Error(
      `Orca keeps up to ${CUSTOM_ACP_AGENT_LIMITS.agents} custom agents. Remove one to add another.`
    )
  }
  const { installation } = installFor(registryId, store)
  installation.install()
  return catalogAgent(listing, saved, await installation.status(false))
}

/** Stops the agent's chats, removes Orca's copy, then its settings row. */
export async function removeAcpRegistryAgent(
  registryId: string,
  store: SettingsStore
): Promise<void> {
  const { installation } = installFor(registryId, store)
  installation.remove()
}
