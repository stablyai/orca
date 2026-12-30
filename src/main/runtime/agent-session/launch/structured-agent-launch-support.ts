import { createHash } from 'node:crypto'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { structuredAgentSettingsEnv } from '../environment/structured-agent-launch-env'
import {
  checkAgentCliVersion,
  launchableRelease,
  type AgentCliVersionCheck
} from '../../../agent-launch/preflight/agent-cli-version-probe'
import {
  resolveStructuredAgentSessionCreateSupport,
  warnStructuredAgentSessionCreateUnsupported,
  type StructuredAgentSessionCreateSupport
} from '../../../native-chat/agent-launch/structured-agent-session-create-support'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import {
  refreshHostAgentBaseEnvironmentAfterMiss,
  resolveHostAgentBaseEnvironment,
  createStructuredAgentEnvironmentResolvers,
  hostShellEnvironment,
  structuredAgentBaseEnvironment
} from '../environment/structured-agent-shell-environment'
import { inheritWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredChatHost } from '../../session-tabs/chat/structured-chat-host-contract'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { structuredChatUnavailableOnPlatform } from '../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import type { AgentCliInstallationProblem } from '../../../../shared/agent-launch/catalog/agent-cli-installation-problem'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { agentSessionInstallCommand } from '../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'

export type LaunchEnvironmentSettings = Pick<
  GlobalSettings,
  | 'agentDefaultEnv'
  | 'nativeChatInheritShellEnvironment'
  | 'nativeChatShellEnvironmentVariables'
  | 'httpProxyUrl'
  | 'httpProxyBypassRules'
> &
  Partial<Pick<GlobalSettings, 'agentCmdOverrides' | 'antigravityChatAuth'>> &
  AgentLaunchProfileSettings

/** What the check reads from the runtime asking it. */
type LaunchSettingsHost = { requireStore(): { getSettings(): LaunchEnvironmentSettings } }

// Opening a new chat asks twice in a row, and some CLIs take a second to say their version. Only that
// pre-check reuses an answer: a Refresh and the launch itself read the version again.
const READY_REUSE_MS = 2_000
const recentReady = new BoundedMap<string, { checked: AgentCliVersionCheck; at: number }>({
  maxEntries: 16
})

/** Check the installed release with launch settings in cwd. Null means no version check. */
export async function observeStructuredAgentLaunch(
  agent: string,
  cwd: () => Promise<string>,
  host: LaunchSettingsHost,
  refreshShellOnMiss: boolean,
  reuseRecent = false,
  requireRunnableCommand = false
): Promise<AgentCliVersionCheck | null> {
  const metadata = structuredAgentRuntimeMetadata(agent)
  const check = metadata?.launchCheck
  // Agents without a version check still resolve a saved Command before workspace creation.
  const resolveLaunch =
    check?.resolveLaunch ?? (requireRunnableCommand && metadata?.chatProgram?.resolve)
  if (!resolveLaunch) {
    return null
  }
  const settings = host.requireStore().getSettings()
  if (!check && (!isTuiAgent(agent) || !hasExplicitTuiLaunchCommand(settings, agent))) {
    return null
  }
  let directory: Promise<string> | undefined
  const once = () => (directory ??= cwd())
  // Resolved as a launch resolves, sharing its refresh, so an agent installed since the shell was
  // last read counts and a found one never waits.
  const launch = await resolveAgainAfterRefreshOnMissingProgram(
    async () =>
      resolveLaunch(await resolveHostStructuredAgentLaunchEnvironment(agent, settings), settings),
    refreshShellOnMiss ? refreshHostAgentBaseEnvironmentAfterMiss : undefined,
    { env: ({ env }) => env, cwd: once }
  ).catch((error: unknown) => {
    // cliMissing: what is here by its name is not the program, so it is missing like one never installed.
    if (isAgentSessionPreSpawnError(error) && error.reason === 'cliMissing') {
      return null
    }
    throw error
  })
  if (!launch) {
    return { status: 'missing', version: null }
  }
  if (!check) {
    return null
  }
  const input = {
    agent,
    program: launch.command,
    prefixArgs: [...launch.prefixArgs, ...(check.versionArgs ?? [])],
    cwd: await once(),
    env: launch.env
  }
  const key = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const recent = reuseRecent ? recentReady.get(key) : undefined
  if (recent && performance.now() - recent.at < READY_REUSE_MS) {
    return recent.checked
  }
  const checked = await checkAgentCliVersion(input, check.minimumVersions)
  if (checked.status === 'ready') {
    recentReady.set(key, { checked, at: performance.now() })
  }
  return checked
}

/** Whether a new chat would start on the host's own program, as its account home selects one. */
export async function structuredAgentHostAlternativeReady(
  agent: string,
  host: LaunchSettingsHost
): Promise<boolean> {
  const program = structuredAgentRuntimeMetadata(agent)?.chatProgram
  if (!program?.hostAlternative) {
    return false
  }
  const settings = host.requireStore().getSettings()
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  return program.hostAlternative(env, settings).catch(() => false)
}

/** Admission's answer in the workspace `cwd` names: only a too-old or unstartable binary, a workspace
 *  `cwd` the probe cannot enter, or, where Orca installs no release, a host program that cannot serve
 *  the chat keeps the terminal. A too-old release names itself, so a refusal can say which version
 *  chats need; an inaccessible `cwd` is flagged so the refusal blames the folder, not the agent. With
 *  `admitMissingCli`, a missing one is admitted: the start's cliMissing failure offers Install. */
export async function structuredAgentLaunchAdmission(
  agent: string,
  cwd: () => Promise<string>,
  host: LaunchSettingsHost,
  admitMissingCli: boolean,
  reuseRecent = false,
  requireRunnableCommand = false
): Promise<{
  supported: boolean
  installation?: AgentCliInstallationProblem
  workspaceAccessDenied?: true
  installedVersion?: string
}> {
  if (structuredAgentRuntimeMetadata(agent)?.chatProgram?.onlyHostAlternative?.()) {
    return { supported: await structuredAgentHostAlternativeReady(agent, host) }
  }
  try {
    const release = await observeStructuredAgentLaunch(
      agent,
      cwd,
      host,
      true,
      reuseRecent,
      requireRunnableCommand
    )
    if (release?.status === 'tooOld' && isTuiAgent(agent)) {
      const { version: installedVersion, minimumVersion } = release
      return { supported: false, installation: { agent, installedVersion, minimumVersion } }
    }
    if (release?.status === 'cwdAccessDenied') {
      return { supported: false, workspaceAccessDenied: true }
    }
    // Why only with Install: elsewhere a missing CLI's refusal is the answer, e.g. an OpenCode 2
    // resume then falls back to `opencode`.
    const offersInstall =
      release?.status === 'missing' &&
      admitMissingCli &&
      agentSessionInstallCommand(agent, process.platform) !== null
    return {
      supported: release === null || launchableRelease(release) || offersInstall,
      ...(release?.status === 'ready' ? { installedVersion: release.version } : {})
    }
  } catch (error) {
    // Other callers let the launch explain an unrunnable Command in the chat.
    if (isAgentSessionPreSpawnError(error)) {
      return { supported: !requireRunnableCommand || error.reason !== 'agentCommandNotRunnable' }
    }
    throw error
  }
}

/** The environment a new local chat launch starts from, before its account binding. */
export async function resolveHostStructuredAgentLaunchEnvironment(
  agent: string,
  settings: LaunchEnvironmentSettings,
  cachedOnly = false
): Promise<Record<string, string>> {
  const base = cachedOnly
    ? structuredAgentBaseEnvironment({
        shellEnv: await hostShellEnvironment(true),
        policy: nativeChatShellEnvironmentPolicy(settings)
      })
    : await resolveHostAgentBaseEnvironment(settings)
  const overlaid = overlayEnvironmentVariables(
    base,
    structuredAgentSettingsEnv(agent, settings),
    process.platform
  )
  inheritWindowsDiscoveryPath(base, overlaid)
  return overlaid
}

/** What a chat start of `agent` on this host launches from, for a child that serves no chat. */
export async function structuredAgentHostLaunchSources(
  agent: StructuredAgentId,
  runtime: {
    parts: {
      host: LaunchSettingsHost
      chatHost: Pick<StructuredChatHost, 'resolveStructuredAgentAccountHome'>
    }
  },
  signal: AbortSignal
): Promise<{
  accountHome: AgentSessionAccountHome
  env: Record<string, string>
  commandSettings: StructuredAgentCommandSettings
  dataDirectory: string
}> {
  const settings = runtime.parts.host.requireStore().getSettings()
  const policy = nativeChatShellEnvironmentPolicy(settings)
  const overlay = structuredAgentSettingsEnv(agent, settings)
  const environment = createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    processEnvironment: { ...process.env },
    resolveShellEnvironmentPolicy: () => policy,
    resolveAgentLaunchEnv: () => overlay
  })
  const release = environment.bindCatalogSources([agent])
  signal.addEventListener('abort', release, { once: true })
  if (signal.aborted) {
    release()
  }
  return {
    accountHome: await runtime.parts.chatHost.resolveStructuredAgentAccountHome(agent),
    env: await environment.resolveAgentEnvironment(agent),
    commandSettings: settings,
    // The chat host's own state root (ensureStructuredAgentSessionHost).
    dataDirectory: getProfileUserDataPath()
  }
}

/** Report pre-spawn refusals from registered location/release checks without installing the host; log the refusing check. */
export async function resolveHostStructuredAgentCreateSupport(input: {
  agent: StructuredAgentId
  /** The folder a new chat would start in, where its CLI is resolved and its version read. */
  workspacePath: () => Promise<string>
  location: AgentSessionExecutionLocation
  runtime: LaunchSettingsHost
  /** For launches with no chat tab to offer an install. */
  requireInstalledChatProgram?: boolean
  requireRunnableCommand?: boolean
  /** A CLI conversation moving into the chat, whose refusal keeps its working terminal. */
  resumesConversation?: boolean
}): Promise<StructuredAgentSessionCreateSupport & { installedVersion?: string }> {
  const { agent, location, runtime } = input
  const supportsLocation =
    structuredAgentRuntimeMetadata(agent)?.supportsLocation(location) ?? false
  const launch = supportsLocation
    ? await structuredAgentLaunchAdmission(
        agent,
        input.workspacePath,
        runtime,
        !input.requireInstalledChatProgram && !input.resumesConversation,
        // Its yes closes the working terminal, so it is read afresh.
        !input.resumesConversation,
        input.requireRunnableCommand
      )
    : null
  const support = resolveStructuredAgentSessionCreateSupport({
    location,
    adapterSupportsCreate: launch?.supported ?? false,
    unavailableOnPlatform: structuredChatUnavailableOnPlatform(agent, process.platform),
    workspaceAccessDenied: launch?.workspaceAccessDenied
  })
  warnStructuredAgentSessionCreateUnsupported(
    agent,
    support,
    supportsLocation ? 'installed-agent' : 'location'
  )
  return {
    ...support,
    ...(launch?.installation ? { installation: launch.installation } : {}),
    ...(launch?.installedVersion ? { installedVersion: launch.installedVersion } : {})
  }
}
