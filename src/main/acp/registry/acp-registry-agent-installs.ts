// Any ACP Registry agent with a build for this host, installed as Orca's copy and saved as a
// custom ACP agent in this host's settings, so its chats run where it is installed.

import { join } from 'node:path'
import type {
  ManagedRuntimeInstallState,
  ManagedRuntimeOperation
} from '../../../shared/agent-launch/installation/managed-runtime-install'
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
import type { ManagedRuntime } from '../../node-runtime/managed-runtime-release'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { stopStructuredAgentChats } from '../../runtime/agent-session/lifecycle/structured-agent-chat-stop'
import { customAcpLaunchGate } from '../custom/custom-acp-launch-spec'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  acpRegistryAgent,
  acpRegistryAgents,
  acpRegistryTarget,
  knownAcpRegistryAgent,
  type AcpRegistryAgent
} from './acp-registry-catalog'
import { acpRegistryRelease, acpRegistryTargetMember } from './acp-registry-managed-runtime'

type SettingsStore = Pick<RuntimeStore, 'getSettings' | 'updateSettings'>

type Release = NonNullable<Awaited<ReturnType<typeof acpRegistryRelease>>>

type Install = {
  installation: ManagedRuntimeInstallation
  runtime: ManagedRuntime
  /** The pinned release with the listing it came from, so the saved row launches what was installed. */
  release: () => Release | null
  /** The operation whose outcome the settings already hold, or failed to take. */
  saved: string | null
  /** Why the settings refused that operation's outcome. */
  settingsError?: string
  /** Writes a succeeded operation's outcome into settings once; any status read may land it. */
  settle: (state: ManagedRuntimeInstallState) => void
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
  // Listeners register the saved agents for Chat; without them a change waits for a restart.
  store.updateSettings(
    {
      customAcpAgents: agents,
      ...(defaultCustomAcpAgent && !keepsDefault ? { defaultCustomAcpAgent: null } : {})
    },
    { notifyListeners: true }
  )
}

/** The agent's settings row for the installed release, keeping the person's own choices. */
function installedAgents(
  store: SettingsStore,
  registryId: string,
  install: Pick<Install, 'release' | 'runtime'>
): CustomAcpAgent[] {
  const id = acpRegistryCustomAgentId(registryId)
  const release = install.release()
  const member = release && 'executables' in release.pin ? release.pin.executables[0] : undefined
  if (!id || !release || !member) {
    throw new Error(`${registryId}'s listing changed; not saved as an agent.`)
  }
  const { pin, listing, target } = release
  const folder = join(install.runtime.root(getProfileUserDataPath()), pin.version)
  const saved = savedAgents(store)
  const existing = saved.find((agent) => agent.id === id)
  if (!existing && saved.length >= CUSTOM_ACP_AGENT_LIMITS.agents) {
    throw new Error(`Orca already keeps the most custom agents; ${registryId} not saved.`)
  }
  const agent: CustomAcpAgent = {
    ...existing,
    id,
    name: existing?.name ?? (listing.name ?? registryId).slice(0, CUSTOM_ACP_AGENT_LIMITS.name),
    command: join(folder, ...member.split('/')),
    args: [...(target.args ?? [])],
    env: { ...target.env, ...existing?.env },
    // Trusting a download to run is not consent to approve its tool requests unasked; a saved row
    // keeps what it already grants, where unset reads as full access.
    newChatPermission: existing ? (existing.newChatPermission ?? 'full-access') : 'ask',
    registry: { id: registryId, version: pin.version }
  }
  // Normalizing drops a row, or its registry tag, past its limits; either reads as uninstalled.
  const [kept] = normalizeCustomAcpAgents([agent])
  if (kept?.registry?.id !== registryId || kept.registry.version !== pin.version) {
    throw new Error(
      `${registryId} ${pin.version}'s settings exceed Orca's limits; not saved as an agent.`
    )
  }
  return existing ? saved.map((row) => (row.id === id ? agent : row)) : [...saved, agent]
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
  let release: Release | null = null
  /** The release the fenced swap saved; each install refreshes `release`, so it matches only that one. */
  let adopted: Release | null = null
  // Shares the agent's launch gate, so no chat or check starts between the stop and the change.
  const fence = <T>(work: () => Promise<T>): Promise<T> =>
    customAcpLaunchGate(agent, label).run(() => stopStructuredAgentChats(agent, label), work)
  const runtime: ManagedRuntime = {
    label,
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'acp-registry', registryId),
    // Read from the registry's own cache, so Update installs the version the catalog lists. Its
    // sha256 (or the one published beside the archive) still vouches for the download.
    pin: () => release?.pin ?? null,
    refreshPin: async (signal) => {
      const next = await acpRegistryRelease(registryId, label, () => true, signal)
      // Refuse a release settings can't hold before downloading it, not after publishing it.
      if (next) {
        installedAgents(store, registryId, { release: () => next, runtime })
      }
      release = next
    },
    // Custom-agent launches use the saved path, so its release outlives an update settings refused.
    retained: () => savedAgents(store).find((row) => row.id === agent)?.registry?.version ?? null,
    // The saved row keeps launching this path, so the swap waits out its checks and chats and
    // happens only when settings will take the new row.
    replacing: (swap) => {
      const rows = () => installedAgents(store, registryId, { release: () => release, runtime })
      rows()
      return fence(async () => {
        rows()
        await swap()
        try {
          saveAgents(store, rows())
          adopted = release
        } catch {
          // Files are published either way; settle saves once more and reports a second failure.
        }
      })
    }
  }
  const installation = new ManagedRuntimeInstallation(agent, runtime, {
    dataDirectory: getProfileUserDataPath(),
    program: 'server',
    findExternal: async () => false,
    // Update is the person's choice here: the catalog offers it.
    updatesEnabled: () => false,
    fence
  })
  const install: Install = {
    installation,
    runtime,
    release: () => release,
    saved: null,
    settle: ({ operation }) => {
      if (operation?.phase !== 'succeeded' || install.saved === operation.id) {
        return
      }
      try {
        if (operation.kind === 'install') {
          // A fenced swap already saved this release; saving again would undo edits made since.
          if (adopted !== release) {
            saveAgents(store, installedAgents(store, registryId, install))
          }
        } else {
          saveAgents(
            store,
            savedAgents(store).filter((row) => row.id !== agent)
          )
        }
        install.settingsError = undefined
      } catch (error) {
        console.warn(`[acp-registry] ${registryId} settings not updated:`, error)
        install.settingsError = error instanceof Error ? error.message : String(error)
      }
      install.saved = operation.id
    }
  }
  installation.subscribe(() => {
    void installation
      .status(false)
      .then(install.settle)
      .catch((error: unknown) => {
        console.warn(`[acp-registry] ${registryId} status not read:`, error)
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

async function installState(registryId: string): Promise<ManagedRuntimeInstallState | null> {
  const install = installs.get(registryId)
  const state = (await install?.installation.status(false)) ?? null
  const operation = state?.operation
  if (!install || !state || operation?.phase !== 'succeeded') {
    return state
  }
  // Reading it lands its settings row, so a read never reports success the settings lack.
  install.settle(state)
  return install.settingsError
    ? {
        ...state,
        operation: { ...operation, phase: 'failed' as const, error: install.settingsError }
      }
    : state
}

/** The latest install or removal of `registryId` on this host, listed or not; null when it has none. */
export async function acpRegistryOperation(
  registryId: string
): Promise<ManagedRuntimeOperation | null> {
  return (await installState(registryId))?.operation ?? null
}

export async function listAcpRegistryCatalog(
  store: SettingsStore,
  signal?: AbortSignal
): Promise<AcpRegistryCatalog> {
  let error: string | undefined
  const noteError = (failure: unknown): void => {
    error = failure instanceof Error ? failure.message : String(failure)
  }
  const listings = await acpRegistryAgents(signal, noteError).catch((failure: unknown) => {
    noteError(failure)
    return []
  })
  const states = await Promise.all(listings.map((listing) => installState(listing.id)))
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

/** Stops the agent's chats, removes Orca's copy, then its settings row; returns the removal to follow. */
export async function removeAcpRegistryAgent(
  registryId: string,
  store: SettingsStore
): Promise<ManagedRuntimeOperation> {
  const { installation } = installFor(registryId, store)
  return installation.remove()
}
