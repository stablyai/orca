// Share/cache this host's agent health independently of readers. Probe each registration in server home; launches recheck in their workspace.

import { homedir } from 'node:os'
import { posix, resolve, win32 } from 'node:path'
import type { AgentSessionAgentAvailability } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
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
import {
  recaptureHostShellEnvironment,
  refreshHostAgentBaseEnvironmentAfterMiss
} from '../environment/structured-agent-shell-environment'
import { readWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { structuredChatUnavailableOnPlatform } from '#shared/agent-session/capabilities/structured-chat-platform-support'
import { chatProgramInstalled } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { normalizePathEntry } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveExecutableCommandAsync,
  withCliCommandLookupPass
} from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { bareCommandAbsentFromSpawnPath } from '../../../native-chat/agent-launch/structured-agent-command-resolution'

export type StructuredAgentAvailabilityReader = (
  agents: readonly AgentSessionAgentAvailability[],
  revision?: number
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

type ObservedChatProgram = {
  status: NonNullable<AgentSessionAgentAvailability['chatProgram']>
  refreshableOnMiss: boolean
}

/** Resolve chat program, spawning only where resolution asks a file what it is; bare names miss unless relative PATH entries require workspace resolution. */
async function inspectChatProgram(
  { definition: { agent }, chatProgram, supportsLocation }: StructuredAgentRuntimeMetadata,
  host: HealthHost,
  cachedOnly = false,
  cwd?: string
): Promise<ObservedChatProgram> {
  if (!chatProgram) {
    return { status: 'unknown', refreshableOnMiss: false }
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
    if (cwd) {
      if (!command) {
        return { status: 'missing', refreshableOnMiss: true }
      }
      if (/[\\/]/.test(command)) {
        const found = await resolveExecutableCommandAsync(resolve(cwd, command))
        return { status: found ? 'available' : 'missing', refreshableOnMiss: false }
      }
      const found = !(await bareCommandAbsentFromSpawnPath(
        command,
        readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
        cwd
      ))
      return { status: found ? 'available' : 'missing', refreshableOnMiss: !found }
    }
    const { delimiter, isAbsolute } = process.platform === 'win32' ? win32 : posix
    if (isAbsolute(command)) {
      const found = await resolveExecutableCommandAsync(command)
      return { status: found ? 'available' : 'missing', refreshableOnMiss: false }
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
      return { status: 'unknown', refreshableOnMiss: false }
    }
  } catch {
    return { status: 'unknown', refreshableOnMiss: false }
  }
  if (
    supportsLocation(HOST_LOCATION) &&
    (await chatProgram.hostAlternative?.(shellEnv, settings))
  ) {
    return { status: 'available', refreshableOnMiss: false }
  }
  return {
    status: chatProgram.installable?.() ? 'installable' : 'missing',
    refreshableOnMiss: true
  }
}

async function observeChatProgram(
  metadata: StructuredAgentRuntimeMetadata,
  host: HealthHost,
  cachedOnly = false,
  cwd?: string
): Promise<NonNullable<AgentSessionAgentAvailability['chatProgram']>> {
  return (await inspectChatProgram(metadata, host, cachedOnly, cwd)).status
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
  host: HealthHost,
  cwd?: string,
  refreshOnMiss = false
): Promise<boolean> {
  if (!metadata.supportsLocation(HOST_LOCATION)) {
    return false
  }
  const check = async (): Promise<{ available: boolean; refreshableOnMiss: boolean }> => {
    if (metadata.chatProgram?.onlyHostAlternative?.()) {
      try {
        const settings = host.requireStore().getSettings()
        const env = await resolveHostStructuredAgentLaunchEnvironment(
          metadata.definition.agent,
          settings,
          true
        )
        const available = Boolean(await metadata.chatProgram.hostAlternative?.(env, settings))
        return { available, refreshableOnMiss: !available }
      } catch {
        return { available: false, refreshableOnMiss: false }
      }
    }
    const observed = await inspectChatProgram(metadata, host, true, cwd).catch(
      (): ObservedChatProgram => ({ status: 'unknown', refreshableOnMiss: false })
    )
    return {
      available: chatProgramInstalled(observed.status),
      refreshableOnMiss: observed.refreshableOnMiss
    }
  }
  const askedAt = refreshOnMiss ? Date.now() : 0
  const first = await check()
  if (first.available || !refreshOnMiss || !first.refreshableOnMiss) {
    return first.available
  }
  await refreshHostAgentBaseEnvironmentAfterMiss(askedAt)
  return (await check()).available
}

/** One-shot single-agent check without starting the shared availability monitor; spawns only where resolution asks a file what it is. */
export async function structuredAgentChatProgramInstalled(
  agent: string,
  host: HealthHost,
  cwd?: string,
  options?: { refreshOnMiss?: boolean }
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return metadata
    ? isChatProgramAvailableOnHost(metadata, host, cwd, options?.refreshOnMiss)
    : false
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
  let latest: { agents: readonly AgentSessionAgentAvailability[]; revision: number } | undefined
  let pass = 0
  const derive = (capture = true): number => {
    const mine = ++pass
    // Explicit Refresh already captured; first use and settings changes need fresh facts.
    void (capture ? recaptureHostShellEnvironment() : Promise.resolve())
      .catch(() => undefined)
      .then(() =>
        withCliCommandLookupPass(() =>
          Promise.all(
            structuredAgentRuntimeMetadataList().map(
              async (agent): Promise<AgentSessionAgentAvailability> => {
                const [host, chatProgram] = await Promise.all([
                  observeHostAgent(agent, runtimeHost),
                  observeChatProgram(agent, runtimeHost)
                ])
                return { ...host, chatProgram }
              }
            )
          )
        )
      )
      .then((agents) => {
        // A newer pass supersedes this one, so nothing is owed after it.
        if (mine === pass) {
          latest = { agents, revision: mine }
          readers.forEach((read) => read(agents, mine))
        }
      })
    return mine
  }
  store?.onSettingsChanged?.((updates) => {
    if (HEALTH_SETTINGS.some((key) => key in updates)) {
      derive()
    }
  })
  onAgentsRefreshedOnHost(() => derive(false))
  onManagedRuntimeReleasesChanged(() => {
    derive(false)
  })
  onCustomAcpAgentsChanged(() => {
    derive(false)
  })
  // A host program's new answer (e.g. agy found incompatible at a chat start) changes its chat program.
  ACP_LAUNCH_SPECS.forEach((spec) =>
    spec.hostBackend?.onSelectionChanged?.(() => {
      derive(false)
    })
  )
  derive()
  return {
    /** Reads the latest snapshot and every later one; returns the release. */
    subscribe(read: StructuredAgentAvailabilityReader): () => void {
      readers.add(read)
      if (latest) {
        read(latest.agents, latest.revision)
      }
      return () => readers.delete(read)
    }
  }
}
