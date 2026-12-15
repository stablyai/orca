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
  type LaunchEnvironmentSettings
} from './structured-agent-launch-support'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata
} from '../installation/structured-agent-runtime-metadata'
import type { StructuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-registration-types'
import { recaptureHostShellEnvironment } from '../environment/structured-agent-shell-environment'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { structuredChatUnavailableOnPlatform } from '../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { chatProgramInstalled } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { normalizePathEntry } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { withCliCommandLookupPass } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { structuredAgentCommandPlan } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  installedManagedAgentCommand,
  isManagedAgentCli
} from '../../../managed-agent-cli/managed-agent-cli-registry'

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
  runtime: HealthRuntime
): Promise<AgentSessionAgentAvailability> {
  if (chatProgram?.onlyHostAlternative?.() && supportsLocation(HOST_LOCATION)) {
    const ready = await structuredAgentHostAlternativeReady(agent, runtime).catch(() => null)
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
    false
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
  cwd?: string,
  // One-shot list checks may probe a shim manager (bounded, cached) while keeping the cached shell env.
  shimCachedOnly = cachedOnly
): Promise<NonNullable<AgentSessionAgentAvailability['chatProgram']>> {
  if (!chatProgram) {
    return 'unknown'
  }
  let shellEnv: Record<string, string>
  let settings: LaunchEnvironmentSettings
  try {
    settings = runtime.requireStore().getSettings()
    shellEnv = await resolveHostStructuredAgentLaunchEnvironment(agent, settings, cachedOnly)
    const { command, env } = await chatProgram.resolve(shellEnv, settings)
    const { delimiter, isAbsolute } = process.platform === 'win32' ? win32 : posix
    if (isAbsolute(command)) {
      const { resolveActiveAgentCommandCandidate } =
        await import('../../../../shared/shell/command-resolution/version-manager-shims')
      const {
        isUnderWindowsDriveMount,
        readGuestWindowsDriveMountsAsync,
        withoutWindowsDriveMountDirs
      } = await import('../../../wsl/filesystem/wsl-guest-windows-drive-path')
      const acpSpec = ACP_LAUNCH_SPECS.find((spec) => spec.agent === agent)
      const override =
        isTuiAgent(agent) && !acpSpec?.ignoreAgentCommandSetting
          ? settings.agentCmdOverrides?.[agent]?.trim()
          : ''
      const overrideProgram = override
        ? (structuredAgentCommandPlan(override, process.platform)?.program ?? override)
        : ''
      // Like a shell, a bare override name keeps searching PATH; only a literal path is pinned.
      const pinned = Boolean(overrideProgram) && /[\\/]/.test(overrideProgram)
      const guestMounts = await readGuestWindowsDriveMountsAsync()
      const wslOpts =
        guestMounts.length > 0
          ? {
              pathEnv: withoutWindowsDriveMountDirs(env.PATH ?? env.Path ?? '', guestMounts),
              installDirAllowed: (dir: string) => !isUnderWindowsDriveMount(dir, guestMounts)
            }
          : {}
      if (
        (await resolveActiveAgentCommandCandidate(command, {
          env,
          // Without a workspace, the shim check picks the platform's home itself.
          ...(cwd ? { cwd } : {}),
          useCachedOnly: shimCachedOnly,
          allowFallbackSearch: !pinned,
          extraInstallDirs:
            acpSpec?.installDirectories({
              env,
              homePath: env.HOME ?? env.USERPROFILE ?? homedir()
            }) ?? [],
          ...wslOpts
        })) !== null
      ) {
        return 'available'
      }
      if (override) {
        return 'unknown'
      }
      if (isManagedAgentCli(agent) && installedManagedAgentCommand(agent) !== null) {
        return 'available'
      }
    }
    const path = (env.PATH ?? env.Path ?? '').split(delimiter)
    // A literal `~` entry (e.g. macOS /etc/paths.d/dotnet-cli-tools) practically never names a
    // workspace dir: execvp/libuv never expand it.
    // Also reached after an inactive shim, whose fall-through skips relative PATH entries.
    if (
      (!isAbsolute(command) && /[\\/]/.test(command)) ||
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
  runtime: HealthRuntime,
  cwd?: string
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return Boolean(
    metadata?.chatProgram?.installable &&
    (await observeChatProgram(metadata, runtime, false, cwd)) === 'installable'
  )
}

async function isChatProgramAvailableOnHost(
  metadata: StructuredAgentRuntimeMetadata,
  runtime: HealthRuntime,
  cwd?: string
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
    await observeChatProgram(metadata, runtime, true, cwd, false).catch(() => 'unknown' as const)
  )
}

/** One-shot single-agent check without shell capture or starting the shared availability monitor. */
export async function structuredAgentChatProgramInstalled(
  agent: string,
  runtime: HealthRuntime
): Promise<boolean> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  return metadata ? isChatProgramAvailableOnHost(metadata, runtime) : false
}

/** One-shot check of installed structured chat programs without shell capture or starting the shared monitor. */
export async function installedStructuredChatAgents(
  runtime: HealthRuntime,
  options?: { onlyAgent?: string; skipAgents?: ReadonlySet<string>; cwd?: string }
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
        (await isChatProgramAvailableOnHost(metadata, runtime, options?.cwd))
          ? metadata.definition.agent
          : null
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
  const derive = (capture = true): void => {
    const mine = ++pass
    // Explicit Refresh already captured; first use and settings changes need fresh facts.
    void (capture ? recaptureHostShellEnvironment() : Promise.resolve())
      .catch(() => undefined)
      .then(() =>
        withCliCommandLookupPass(() =>
          Promise.all(
            STRUCTURED_AGENT_RUNTIME_METADATA.map(
              async (agent): Promise<AgentSessionAgentAvailability> => {
                const [host, chatProgram] = await Promise.all([
                  observeHostAgent(agent, runtime),
                  observeChatProgram(agent, runtime)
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
          latest = agents
          readers.forEach((read) => read(agents))
        }
      })
  }
  store?.onSettingsChanged?.((updates) => {
    if (HEALTH_SETTINGS.some((key) => key in updates)) {
      derive()
    }
  })
  onAgentsRefreshedOnHost(() => derive(false))
  onManagedRuntimeReleasesChanged(() => derive(false))
  // A host program's new answer (e.g. agy found incompatible at a chat start) changes its chat program.
  ACP_LAUNCH_SPECS.forEach((spec) => spec.hostBackend?.onSelectionChanged?.(() => derive(false)))
  derive()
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
