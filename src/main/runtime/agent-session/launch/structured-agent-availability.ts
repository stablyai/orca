// Share/cache this host's agent health independently of readers. Probe each registration in server home; launches recheck in their workspace.

import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { onManagedRuntimeReleasesChanged } from '../../../node-runtime/managed-runtime-installation'
import { onAgentsRefreshedOnHost } from '../../../preflight/agents-refreshed-on-host'
import { ACP_LAUNCH_SPECS } from '../../../acp/launch/acp-launch-registry'
import {
  observeStructuredAgentLaunch,
  resolveHostStructuredAgentLaunchEnvironment,
  structuredAgentHostAlternativeReady,
  type LaunchEnvironmentSettings,
  type PreResolvedLaunchContext
} from './structured-agent-launch-support'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata
} from '../installation/structured-agent-runtime-metadata'
import type { StructuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-registration-types'
import {
  ensureInitialHostShellEnvironment,
  hostShellEnvironmentRevision,
  recaptureHostShellEnvironment,
  resolveHostAgentBaseEnvironment
} from '../environment/structured-agent-shell-environment'
import { structuredAgentSettingsEnv } from '../environment/structured-agent-launch-env'
import { clearAgentCliVersionCache } from '../../../agent-launch/preflight/agent-cli-version-probe'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { structuredChatUnavailableOnPlatform } from '../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { chatProgramInstalled } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { normalizePathEntry } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { withCliCommandLookupPass } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'

export type StructuredAgentAvailabilityReader = (
  agents: readonly AgentSessionAgentAvailability[]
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
  ...SHELL_SETTINGS
] as const satisfies readonly (keyof GlobalSettings)[]

// Why native: health is this machine's; a workspace's WSL or remote route is the client's rule.
const HOST_LOCATION: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: '',
  workspaceKind: 'folder'
}

type HealthRuntime = Parameters<typeof observeStructuredAgentLaunch>[2]

async function observeHostAgent(
  { definition: { agent }, supportsLocation, chatProgram }: StructuredAgentRuntimeMetadata,
  runtime: HealthRuntime,
  preResolved?: PreResolvedLaunchContext
): Promise<AgentSessionAgentAvailability> {
  if (chatProgram?.onlyHostAlternative?.() && supportsLocation(HOST_LOCATION)) {
    const ready = await structuredAgentHostAlternativeReady(agent, runtime, preResolved).catch(
      () => null
    )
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
  const seen = await observeStructuredAgentLaunch(
    agent,
    async () => homedir(),
    runtime,
    false,
    preResolved
  ).catch(() => ({ status: 'unknown' as const }))
  if (seen === null || seen.status === 'ready') {
    return { agent, state: 'available' }
  }
  return seen.status === 'tooOld'
    ? { agent, state: 'refused', reason: 'too-old' }
    : { agent, state: 'unknown' }
}

/** Resolve chat program without spawn; bare names miss unless relative PATH entries require workspace resolution. */
async function observeChatProgram(
  { definition: { agent }, chatProgram, supportsLocation }: StructuredAgentRuntimeMetadata,
  runtime: HealthRuntime,
  cachedOnly = false,
  preResolved?: PreResolvedLaunchContext
): Promise<NonNullable<AgentSessionAgentAvailability['chatProgram']>> {
  if (!chatProgram) {
    return 'unknown'
  }
  let shellEnv: Record<string, string>
  let settings: LaunchEnvironmentSettings
  try {
    settings = preResolved?.settings ?? runtime.requireStore().getSettings()
    shellEnv =
      preResolved?.shellEnv ??
      (await resolveHostStructuredAgentLaunchEnvironment(agent, settings, cachedOnly))
    const { command, env } = await chatProgram.resolve(shellEnv, settings)
    const { delimiter, isAbsolute } = process.platform === 'win32' ? win32 : posix
    if (isAbsolute(command)) {
      return 'available'
    }
    const path = (env.PATH ?? env.Path ?? '').split(delimiter)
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
  runtime: HealthRuntime
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return Boolean(
    metadata?.chatProgram?.installable &&
    (await observeChatProgram(metadata, runtime)) === 'installable'
  )
}

async function isChatProgramAvailableOnHost(
  metadata: StructuredAgentRuntimeMetadata,
  runtime: HealthRuntime
): Promise<boolean> {
  if (!metadata.supportsLocation(HOST_LOCATION)) {
    return false
  }
  if (metadata.chatProgram?.onlyHostAlternative?.()) {
    try {
      const settings = runtime.requireStore().getSettings()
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
    await observeChatProgram(metadata, runtime, true).catch(() => 'unknown' as const)
  )
}

/** One-shot single-agent check without spawning or starting the shared availability monitor. */
export async function structuredAgentChatProgramInstalled(
  agent: string,
  runtime: HealthRuntime
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return metadata ? isChatProgramAvailableOnHost(metadata, runtime) : false
}

/** One-shot check of installed structured chat programs without spawning or starting the shared monitor. */
export async function installedStructuredChatAgents(
  runtime: HealthRuntime,
  options?: { onlyAgent?: string; skipAgents?: ReadonlySet<string> }
): Promise<string[]> {
  const candidates = options?.onlyAgent
    ? [structuredAgentRuntimeMetadata(options.onlyAgent)].filter(
        (entry): entry is StructuredAgentRuntimeMetadata =>
          entry !== null && !options.skipAgents?.has(entry.definition.agent)
      )
    : STRUCTURED_AGENT_RUNTIME_METADATA.filter(
        (entry) => !options?.skipAgents?.has(entry.definition.agent)
      )
  if (candidates.length === 0) {
    return []
  }
  return withCliCommandLookupPass(async () => {
    const checked = await Promise.all(
      candidates.map(async (metadata) =>
        (await isChatProgramAvailableOnHost(metadata, runtime)) ? metadata.definition.agent : null
      )
    )
    return checked.filter((agent): agent is string => agent !== null)
  })
}

/** Refresh shell facts on install, settings or agent Refresh; retain health without readers for immediate later subscription. */
export function installStructuredAgentAvailability(
  store: Pick<RuntimeStore, 'onSettingsChanged'> | null,
  runtime: HealthRuntime
) {
  const readers = new Set<StructuredAgentAvailabilityReader>()
  let latest: readonly AgentSessionAgentAvailability[] | undefined
  let pass = 0
  const derive = (capture: 'initial' | 'recapture' | 'none' = 'recapture'): void => {
    const mine = ++pass
    const prepareEnv =
      capture === 'recapture'
        ? recaptureHostShellEnvironment()
        : capture === 'initial'
          ? ensureInitialHostShellEnvironment()
          : Promise.resolve()
    void prepareEnv
      .catch(() => undefined)
      .then(() =>
        withCliCommandLookupPass(async () => {
          const settings = runtime.requireStore().getSettings()
          const baseEnv = await resolveHostAgentBaseEnvironment(settings)
          const cacheRevision = hostShellEnvironmentRevision()
          return Promise.all(
            STRUCTURED_AGENT_RUNTIME_METADATA.map(
              async (agent): Promise<AgentSessionAgentAvailability> => {
                const preResolved: PreResolvedLaunchContext = {
                  settings,
                  shellEnv: overlayEnvironmentVariables(
                    baseEnv,
                    structuredAgentSettingsEnv(agent.definition.agent, settings),
                    process.platform
                  ),
                  cacheRevision
                }
                const [hostAgent, chatProgram] = await Promise.all([
                  observeHostAgent(agent, runtime, preResolved),
                  observeChatProgram(agent, runtime, false, preResolved)
                ])
                return { ...hostAgent, chatProgram }
              }
            )
          )
        })
      )
      .then((agents) => {
        // A newer pass supersedes this one, so nothing is owed after it.
        if (mine === pass) {
          latest = agents
          readers.forEach((read) => read(agents))
        }
      })
  }
  store?.onSettingsChanged?.((updates) => {
    if (HEALTH_SETTINGS.some((key) => key in updates)) {
      derive('recapture')
    }
  })
  onAgentsRefreshedOnHost(() => {
    clearAgentCliVersionCache()
    derive('none')
  })
  onManagedRuntimeReleasesChanged(() => {
    clearAgentCliVersionCache()
    derive('none')
  })
  // A host program's new answer (e.g. agy found incompatible at a chat start) changes its chat program.
  ACP_LAUNCH_SPECS.forEach((spec) => spec.hostBackend?.onSelectionChanged?.(() => derive('none')))
  derive('initial')
  return {
    /** Reads the latest snapshot and every later one; returns the release. */
    subscribe(read: StructuredAgentAvailabilityReader): () => void {
      readers.add(read)
      if (latest) {
        read(latest)
      }
      return () => readers.delete(read)
    }
  }
}
