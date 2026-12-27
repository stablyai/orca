import { CLAUDE_AGENT_VIEW_MOD_SOURCE } from '../../claude/agent-view/agent-view-mod-source'
import { bindRemoteClaudeInterruptReconciliation } from '../transport/ssh-agent-hook-interrupt-reconciliation'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { isAgentStatusHooksEnabled } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import { agentHookServer } from '../server/agent-hook-server'
import {
  createLocalPtyInventoryReader,
  createWslBridgePaneRootReader
} from '../observations/local-tmux-managed-pty'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { getLocalPtyProvider } from '../../providers/pty/registry'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'
import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import {
  getOpenCode2PluginSource,
  getOpenCodePluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import { getPiAgentStatusExtensionSource } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { PluginSources } from '../../../wsl-guest/plugins/installation/plugin-sources'
import {
  resolveWslHookRelayBundle,
  runWslInstallProcess,
  spawnWslRelayProcess,
  type WslRelayLaunchIo
} from './wsl-hook-relay-launch'
import { waitForWslRelaySentinel } from './wsl-hook-relay-sentinel'
import { resolveWslDefaultDistro as resolveSharedWslDefaultDistro } from '../../wsl/discovery/wsl-default-distro'
import {
  deferUntilWslDistroRunning,
  isWslDistroRunning
} from '../../wsl/discovery/wsl-background-distro-gate'
import { isWslAgentHookRelayEnabled } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { wslLocalPtyPresence, type WslLocalPtyPresence } from './wsl-local-pty-presence'
import { readDaemonWslSessions, type DaemonWslSessionVerdict } from './wsl-daemon-pane-sessions'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { startGuestHelperLaunch } from '../../wsl/guest-program/guest-program-launch'
import { wslGuestHelpersHost } from '../../wsl/guest-program/wsl-guest-program-host'
import type { WslHookInstallProps } from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'
import { isDesktopProfileTelemetryOwner } from '../../startup/profile-startup/desktop-profile-instance-lock'
import { isTelemetryEnabled, track } from '../../telemetry/client'

// Concurrent wsl.exe spawns can trigger transient E_UNEXPECTED failures.
export const WSL_RELAY_TRANSIENT_RETRY_DELAY_MS = 2_000

export const FAILURE_COOLDOWN_BASE_MS = 60_000
export const FAILURE_COOLDOWN_MAX_MS = 10 * 60_000
// Rate-limit unsupported Node probes rather than repeating them for every PTY spawn.
export const NO_NODE_COOLDOWN_MS = 10 * 60_000
// Recover without a new PTY spawn so surviving agent sessions regain status updates.
export const RUNNING_TEARDOWN_COOLDOWN_MS = 10_000
// Only stable uptime resets failures; rapid connect/crash loops must keep escalating cooldown.
export const STABLE_UPTIME_MS = 2 * 60_000
// Retry idempotent installs after launch creates configs; the one-shot covers single-spawn sessions.
export const REINSTALL_MIN_INTERVAL_MS = 30_000
export const REINSTALL_ONE_SHOT_DELAY_MS = 60_000

export type WslHookRelayManagerDeps = {
  platform: () => NodeJS.Platform
  remoteHooksEnabled: () => boolean
  hookCoordsEnv: () => Record<string, string>
  /** Restart-stable, instance-unique key for the guest endpoint dir. */
  instanceKey: () => string | null
  resolveBundle: typeof resolveWslHookRelayBundle
  readBundle: (jsPath: string) => Buffer
  listDistros: () => Promise<string[]>
  /** Recovery must not boot a distro the user shut down. */
  isDistroRunning: typeof isWslDistroRunning
  deferUntilRunning: typeof deferUntilWslDistroRunning
  /** Starting a relay runs wsl.exe; only a running distro, or a user act's, may get one. */
  blockedForExec: typeof blockedWslDistroForExec
  spawnRelay: typeof spawnWslRelayProcess
  runInstall: typeof runWslInstallProcess
  waitForSentinel: typeof waitForWslRelaySentinel
  startGuestHelper?: WslRelayLaunchIo['startGuestHelper']
  ingest: (envelope: Record<string, unknown>, connectionId: string) => void
  beginRelaySession?: (connectionId: string) => void
  receiveClaudeAgentView?: (body: unknown) => unknown
  /** The guest root a distro's bridge PTY recorded at launch, for that relay's acquisition proof. */
  resolvePaneRoot?: (connectionId: string, distro: string, paneKey: string) => Promise<unknown>
  bindInterruptReconciliation?: (
    mux: Parameters<typeof bindRemoteClaudeInterruptReconciliation>[1],
    connectionId: string,
    isCurrent: () => boolean
  ) => () => void
  installHooks: typeof installRemoteManagedAgentHooks
  installCodex: (runtimeHomePath: string, distro: string) => Promise<AgentHookInstallStatus | null>
  managedHookSettings: () => ManagedHookDetectionSettings
  /** Update guest plugins without redeploying the relay bundle. */
  pluginSources: () => PluginSources
  warn: (message: string) => void
  transientRetryDelayMs: number
  /** Live bridge terminals per distro; a relay idles out only when its distro has none. */
  bridgePtyPresence: Pick<WslLocalPtyPresence, 'count' | 'onChange'>
  /** Whether the terminal daemon still runs a bridge session there, mounted or not. */
  daemonBridgeSessions: (distro: string) => Promise<DaemonWslSessionVerdict>
  idleStopMs?: number
  reportHookInstall?: (outcome: WslHookInstallProps) => void
}

/** Read the hooks setting live for spawn, reattach, and crash recovery. */
export function isWslHookRelayAllowed(deps: WslHookRelayManagerDeps): boolean {
  return (
    deps.platform() === 'win32' &&
    deps.remoteHooksEnabled() &&
    isAgentStatusHooksEnabled(deps.managedHookSettings())
  )
}

const readBridgePaneRoot = createWslBridgePaneRootReader(
  createLocalPtyInventoryReader({
    getPtyId: getPtyIdForPaneKey,
    listProcesses: () => getLocalPtyProvider().listProcesses()
  }),
  getPtyIdForPaneKey
)

export const defaultWslHookRelayDeps: WslHookRelayManagerDeps = {
  platform: () => process.platform,
  remoteHooksEnabled: () => isWslAgentHookRelayEnabled(),
  hookCoordsEnv: () => agentHookServer.buildPtyEnv(),
  receiveClaudeAgentView: (body) => agentHookServer.claudeAgentViews.receive(body),
  // A restart-stable endpoint namespace lets surviving agents rediscover this instance.
  instanceKey: () => {
    const source = agentHookServer.endpointFilePath
    return source ? createHash('sha256').update(source).digest('hex').slice(0, 12) : null
  },
  bridgePtyPresence: wslLocalPtyPresence,
  daemonBridgeSessions: readDaemonWslSessions,
  resolveBundle: resolveWslHookRelayBundle,
  readBundle: (jsPath) => readFileSync(jsPath),
  // The exec gate's resolver: inside a user act it returns the act's own default.
  listDistros: async () => {
    const distro = await resolveSharedWslDefaultDistro()
    return typeof distro === 'string' ? [distro] : []
  },
  isDistroRunning: isWslDistroRunning,
  deferUntilRunning: deferUntilWslDistroRunning,
  blockedForExec: blockedWslDistroForExec,
  spawnRelay: spawnWslRelayProcess,
  runInstall: runWslInstallProcess,
  waitForSentinel: waitForWslRelaySentinel,
  startGuestHelper: (distro) => startGuestHelperLaunch(wslGuestHelpersHost(distro), 'hook-relay'),
  // WSL advertises no run-serving capability; annotate a copy of the received notification.
  ingest: (envelope, connectionId) => {
    const capped = {
      ...envelope,
      advertisedAgentStatusCapabilities: AGENT_STATUS_LEGACY_UNADVERTISED_PEER_CAPABILITIES
    }
    type IngestEnvelope = Parameters<typeof agentHookServer.ingestRemote>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: envelope is the wire-deserialized notification; ingestRemote independently re-validates paneKey's type before trusting anything here.
    return agentHookServer.ingestRemote(capped as IngestEnvelope, connectionId)
  },
  beginRelaySession: (connectionId) => agentHookServer.beginRemoteRelaySession(connectionId),
  resolvePaneRoot: (connectionId, distro, paneKey) =>
    readBridgePaneRoot(agentHookServer.relayPaneRootIssuer(connectionId), distro, paneKey),
  bindInterruptReconciliation: (mux, connectionId, isCurrent) =>
    bindRemoteClaudeInterruptReconciliation(agentHookServer, mux, connectionId, isCurrent),
  installHooks: (...args) =>
    import('../installation/remote-managed-hook-installers').then(
      ({ installRemoteManagedAgentHooks }) => installRemoteManagedAgentHooks(...args)
    ),
  installCodex: async (runtimeHomePath, distro) => {
    const { codexHookService } = await import('../../codex/hooks/installation/hook-service')
    return codexHookService.installForRuntimeHomeSerialized(runtimeHomePath, {
      runtime: 'wsl',
      wslDistro: distro
    })
  },
  managedHookSettings: () => null,
  pluginSources: () => ({
    claudeAgentViewSource: CLAUDE_AGENT_VIEW_MOD_SOURCE,
    opencodePluginSource: getOpenCodePluginSource(),
    opencode2PluginSource: getOpenCode2PluginSource(),
    piExtensionSource: getPiAgentStatusExtensionSource('pi'),
    ompExtensionSource: getPiAgentStatusExtensionSource('omp')
  }),
  warn: (message) => console.warn(message),
  transientRetryDelayMs: WSL_RELAY_TRANSIENT_RETRY_DELAY_MS,
  reportHookInstall: (outcome) => {
    if (isDesktopProfileTelemetryOwner() && isTelemetryEnabled()) {
      track('wsl_hook_install', outcome)
    }
  }
}
