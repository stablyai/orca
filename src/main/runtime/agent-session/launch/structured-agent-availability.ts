// Share/cache this host's agent health independently of readers. Probe each registration in server home; launches recheck in their workspace.

import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { onManagedRuntimeReleasesChanged } from '../../../node-runtime/managed-runtime-installation'
import { onAgentsRefreshedOnHost } from '../../../preflight/agents-refreshed-on-host'
import { ACP_LAUNCH_SPECS } from '../../../agent-acp/acp-launch-registry'
import { onCustomAcpAgentsChanged } from '../../../acp/launch/custom-acp-launch-registry'
import {
  observeStructuredAgentLaunch,
  resolveHostStructuredAgentLaunchEnvironment,
  structuredAgentHostAlternativeReady,
  type LaunchEnvironmentSettings
} from './structured-agent-launch-support'
import {
  structuredAgentRuntimeMetadata,
  structuredAgentRuntimeMetadataList
} from '../installation/structured-agent-runtime-metadata'
import type { StructuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-registration-types'
import { recaptureHostShellEnvironment } from '../environment/structured-agent-shell-environment'
import { readWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { structuredChatUnavailableOnPlatform } from '../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { chatProgramInstalled } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { normalizePathEntry } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { withCliCommandLookupPass } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'

/** `versionsPending`: some agents' installed-release checks of this snapshot are still running. */
export type StructuredAgentAvailabilityPublication = { versionsPending: boolean }

export type StructuredAgentAvailabilityReader = (
  agents: readonly AgentSessionAgentAvailability[],
  publication?: StructuredAgentAvailabilityPublication
) => void

// Why: these pick the profile-loading shell the check's environment is captured from.
const SHELL_SETTINGS = ['terminalWindowsShell', 'terminalWindowsPowerShellImplementation'] as const
/** Every setting the snapshot reads, so a change to any of them can change it. */
const HEALTH_SETTINGS = [
  'agentCmdOverrides',
  'agentDefaultEnv',
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables',
  // Why: the saved method picks the home new Antigravity chats run agy in (hostAlternative).
  'antigravityChatAuth',
  'customAcpAgents',
  ...SHELL_SETTINGS
] as const satisfies readonly (keyof GlobalSettings)[]

// Why native: health is this machine's; a workspace's WSL or remote route is the client's rule.
const HOST_LOCATION: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: '',
  workspaceKind: 'folder'
}

type HealthHost = Parameters<typeof observeStructuredAgentLaunch>[2]

async function observeHostAgent(
  { definition: { agent }, supportsLocation, chatProgram }: StructuredAgentRuntimeMetadata,
  host: HealthHost
): Promise<AgentSessionAgentAvailability> {
  if (chatProgram?.onlyHostAlternative?.() && supportsLocation(HOST_LOCATION)) {
    const ready = await structuredAgentHostAlternativeReady(agent, host).catch(() => null)
    if (ready !== false) {
      return { agent, state: ready ? 'available' : 'unknown' }
    }
  }
  if (!supportsLocation(HOST_LOCATION) || chatProgram?.onlyHostAlternative?.()) {
    const reason = structuredChatUnavailableOnPlatform(agent, process.platform)
      ? 'windows'
      : 'agent'
    return { agent, state: 'refused', reason }
  }
  // A failed probe or an unrunnable Command setting says nothing about the installed release.
  const seen = await observeStructuredAgentLaunch(agent, async () => homedir(), host, false).catch(
    () => ({ status: 'unknown' as const })
  )
  if (seen === null || seen.status === 'ready') {
    return { agent, state: 'available' }
  }
  return seen.status === 'tooOld'
    ? { agent, state: 'refused', reason: 'too-old' }
    : { agent, state: 'unknown' }
}

/** Resolve chat program, spawning only where resolution asks a file what it is; bare names miss unless relative PATH entries require workspace resolution. */
async function observeChatProgram(
  { definition: { agent }, chatProgram, supportsLocation }: StructuredAgentRuntimeMetadata,
  host: HealthHost,
  cachedOnly = false
): Promise<NonNullable<AgentSessionAgentAvailability['chatProgram']>> {
  if (!chatProgram) {
    return 'unknown'
  }
  let shellEnv: Record<string, string>
  let settings: LaunchEnvironmentSettings
  try {
    settings = host.requireStore().getSettings()
    shellEnv = await resolveHostStructuredAgentLaunchEnvironment(agent, settings, cachedOnly)
    // cliMissing: what is here by its name is not the program (another tool, a Windows copy in WSL): not found, and with no PATH the workspace check below has nothing to wait on.
    const { command, env } = await Promise.resolve(chatProgram.resolve(shellEnv, settings)).catch(
      (error: unknown): { command: string; env: Record<string, string> } => {
        if (isAgentSessionPreSpawnError(error) && error.reason === 'cliMissing') {
          return { command: '', env: {} }
        }
        throw error
      }
    )
    const { delimiter, isAbsolute } = process.platform === 'win32' ? win32 : posix
    if (isAbsolute(command)) {
      return 'available'
    }
    const path = (readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? '').split(delimiter)
    // A literal `~` entry (e.g. macOS /etc/paths.d/dotnet-cli-tools) practically never names a
    // workspace dir: execvp/libuv never expand it.
    if (
      /[\\/]/.test(command) ||
      path.some((rawEntry) => {
        const entry = normalizePathEntry(process.platform, rawEntry.trim())
        return entry && !isAbsolute(entry) && !/^~(?:[\\/]|$)/.test(entry)
      })
    ) {
      return 'unknown'
    }
  } catch {
    return 'unknown'
  }
  if (
    supportsLocation(HOST_LOCATION) &&
    (await chatProgram.hostAlternative?.(shellEnv, settings))
  ) {
    return 'available'
  }
  return chatProgram.installable?.() ? 'installable' : 'missing'
}

/** True when a chat start would fail until Orca installs the agent's chat program on this host. */
export async function structuredAgentChatProgramNeedsInstall(
  agent: string,
  host: HealthHost
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return Boolean(
    metadata?.chatProgram?.installable &&
    (await observeChatProgram(metadata, host)) === 'installable'
  )
}

async function isChatProgramAvailableOnHost(
  metadata: StructuredAgentRuntimeMetadata,
  host: HealthHost
): Promise<boolean> {
  if (!metadata.supportsLocation(HOST_LOCATION)) {
    return false
  }
  if (metadata.chatProgram?.onlyHostAlternative?.()) {
    try {
      const settings = host.requireStore().getSettings()
      const env = await resolveHostStructuredAgentLaunchEnvironment(
        metadata.definition.agent,
        settings,
        true
      )
      return Boolean(await metadata.chatProgram.hostAlternative?.(env, settings))
    } catch {
      return false
    }
  }
  return chatProgramInstalled(
    await observeChatProgram(metadata, host, true).catch(() => 'unknown' as const)
  )
}

/** One-shot single-agent check without starting the shared availability monitor; spawns only where resolution asks a file what it is. */
export async function structuredAgentChatProgramInstalled(
  agent: string,
  host: HealthHost
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return metadata ? isChatProgramAvailableOnHost(metadata, host) : false
}

/** `agents`' chat programs as this host has them now, from the shell facts the snapshot last captured. */
export function structuredAgentChatPrograms(
  agents: readonly string[],
  host: HealthHost
): Promise<ReadonlyMap<string, AgentSessionAgentAvailability['chatProgram']>> {
  const looked = structuredAgentRuntimeMetadataList().filter(({ definition }) =>
    agents.includes(definition.agent)
  )
  return withCliCommandLookupPass(
    async () =>
      new Map(
        await Promise.all(
          looked.map(
            async (metadata) =>
              [metadata.definition.agent, await observeChatProgram(metadata, host, true)] as const
          )
        )
      )
  )
}

/** One-shot check of installed structured chat programs without starting the shared monitor; spawns only where resolution asks a file what it is. */
export async function installedStructuredChatAgents(
  host: HealthHost,
  options?: { onlyAgent?: string; skipAgents?: ReadonlySet<string> }
): Promise<string[]> {
  const candidates = options?.onlyAgent
    ? [structuredAgentRuntimeMetadata(options.onlyAgent)].filter(
        (entry): entry is StructuredAgentRuntimeMetadata =>
          entry !== null && !options.skipAgents?.has(entry.definition.agent)
      )
    : structuredAgentRuntimeMetadataList().filter(
        (entry) => !options?.skipAgents?.has(entry.definition.agent)
      )
  if (candidates.length === 0) {
    return []
  }
  return withCliCommandLookupPass(async () => {
    const checked = await Promise.all(
      candidates.map(async (metadata) =>
        (await isChatProgramAvailableOnHost(metadata, host)) ? metadata.definition.agent : null
      )
    )
    return checked.filter((agent): agent is string => agent !== null)
  })
}

/** Refresh shell facts on install, settings or agent Refresh; retain health without readers for immediate later subscription. */
export function installStructuredAgentAvailability(
  store: Pick<RuntimeStore, 'onSettingsChanged'> | null,
  runtimeHost: HealthHost
) {
  const readers = new Set<StructuredAgentAvailabilityReader>()
  let latest: readonly AgentSessionAgentAvailability[] | undefined
  let latestSettled: readonly AgentSessionAgentAvailability[] | undefined
  let latestVersionsPending = false
  let pass = 0
  const derive = (capture = true): void => {
    const mine = ++pass
    // Explicit Refresh already captured; first use and settings changes need fresh facts.
    void (capture ? recaptureHostShellEnvironment() : Promise.resolve())
      .catch(() => undefined)
      .then(() =>
        withCliCommandLookupPass(() => {
          // Why: each `--version` check can take up to 5 s, and the + menu shows loading rows until
          // a snapshot arrives. Publish once every chat program is known, with an agent's earlier
          // answer (or `unknown`) until its check finishes, then update as checks settle.
          const earlier = new Map((latestSettled ?? latest)?.map((entry) => [entry.agent, entry]))
          // One capture per pass keeps rows and metadata aligned if custom agents change meanwhile.
          const registered = structuredAgentRuntimeMetadataList()
          const rows: {
            agent: string
            host: AgentSessionAgentAvailability | undefined
            chatProgram: AgentSessionAgentAvailability['chatProgram']
          }[] = registered.map((metadata) => ({
            agent: metadata.definition.agent,
            host: undefined,
            chatProgram: undefined
          }))
          const publish = (): void => {
            // A newer pass supersedes this one, so nothing is owed after it.
            if (mine !== pass || rows.some((row) => row.chatProgram === undefined)) {
              return
            }
            const versionsPending = rows.some((row) => row.host === undefined)
            const agents = rows.map(
              ({ agent, host, chatProgram }): AgentSessionAgentAvailability => ({
                ...(host ?? earlier.get(agent) ?? { agent, state: 'unknown' }),
                agent,
                chatProgram
              })
            )
            latest = agents
            latestVersionsPending = versionsPending
            if (!versionsPending) {
              latestSettled = agents
            }
            readers.forEach((read) => read(agents, { versionsPending }))
          }
          return Promise.all(
            rows.map(async (row, index) => {
              const metadata = registered[index]
              await Promise.all([
                observeHostAgent(metadata, runtimeHost).then((host) => {
                  row.host = host
                  publish()
                }),
                observeChatProgram(metadata, runtimeHost).then((chatProgram) => {
                  row.chatProgram = chatProgram
                  publish()
                })
              ])
            })
          )
        })
      )
  }
  store?.onSettingsChanged?.((updates) => {
    if (HEALTH_SETTINGS.some((key) => key in updates)) {
      derive()
    }
  })
  onAgentsRefreshedOnHost(() => derive(false))
  onManagedRuntimeReleasesChanged(() => derive(false))
  onCustomAcpAgentsChanged(() => derive(false))
  // A host program's new answer (e.g. agy found incompatible at a chat start) changes its chat program.
  ACP_LAUNCH_SPECS.forEach((spec) => spec.hostBackend?.onSelectionChanged?.(() => derive(false)))
  derive()
  return {
    /** Reads the latest snapshot and every later one; returns the release. */
    subscribe(read: StructuredAgentAvailabilityReader): () => void {
      readers.add(read)
      // Preserve replay of the last settled roster during an in-flight provisional refresh so
      // settled-only callers (e.g. bots.agentChoices) do not block on superseding refreshes.
      if (latestSettled && latestVersionsPending) {
        read(latestSettled, { versionsPending: false })
        if (readers.has(read) && latest) {
          read(latest, { versionsPending: true })
        }
      } else if (latest) {
        read(latest, { versionsPending: latestVersionsPending })
      }
      return () => readers.delete(read)
    }
  }
}
