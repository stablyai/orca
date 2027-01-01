import { getWorkspaceLineagePolicy } from '#shared/workspace-lineage-policy'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { HostStatusReply } from '#shared/rpc-contract/host-management/status-rpc-results'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { resolveAvailableWindowsTerminalShell } from '#shared/shell/launch/windows-terminal-shell'
import { readCachedGitBashAvailability } from '../../pty/shell-startup/git-bash'
import { agentCliConsentOwner } from '../host-runtime-capabilities'
import {
  hostBrowserUnavailableCause,
  windowsProcessStartTimeStatus
} from '../hosts/advertised-runtime-capabilities'
import { buildRuntimeStatusDegradations } from '../hosts/runtime-status-degradations'
import { serveWslProjectsDegradation } from '../../wsl/host-lifecycle/serve-wsl-projects'
import { WORKTREE_CREATE_MIN_RETENTION_MS } from '../workspaces/creation/worktree-create-idempotency'
import type { RuntimeHost, RuntimeHostDeps } from './runtime-host-contract'

type StatusHost = Pick<RuntimeHost, 'runtimeId' | 'store' | 'accounts'> & {
  readMachineName(): string
}

/** Optional to clients because older hosts lack them; this version always sends them. */
type AlwaysSent =
  | 'capabilities'
  | 'desktopWindowStatus'
  | 'floatingWorkspaceEnabled'
  | 'hostPlatform'
  | 'machineName'
  | 'minCompatibleMobileVersion'
  | 'minCompatibleRuntimeClientVersion'
  | 'protocolVersion'
  | 'runtimeProtocolVersion'
  | 'terminalWindowsShell'
  | 'worktreeCreateIdempotency'

/** What this runtime tells clients about itself: its window, versions, capabilities and what is degraded. */
export function readRuntimeStatus(
  host: StatusHost,
  deps: RuntimeHostDeps
): RuntimeStatus & AddedReplyField<RuntimeStatus, AlwaysSent> {
  const { service, inputs, window } = deps
  // Advertise screencast for renderer/offscreen backends; headless ownership prevents client-local fallback.
  const hasRenderer = window.hasAuthoritativeWindow()
  const hasOffscreen = !hasRenderer && Boolean(deps.browser().browserHostBindings.offscreenBackend)
  const settings = host.store?.getSettings?.()
  const floatingWorkspaceEnabled = settings?.floatingTerminalEnabled === true
  const capabilities = deps.commands().advertisedCapabilities.read({
    hasRenderer,
    hasOffscreen,
    hasUsageRateLimits: host.accounts.usageRateLimits() !== null,
    floatingWorkspaceEnabled,
    consent: agentCliConsentOwner(service) !== undefined
  })
  const degradations = buildRuntimeStatusDegradations(
    service,
    hostBrowserUnavailableCause(service, deps.browser().hostLeases, hasRenderer || hasOffscreen),
    inputs.canRecoverPersistentLocalPtys,
    // A window on the same process brings WSL hosts with it.
    window.headlessServer && !hasRenderer ? serveWslProjectsDegradation(host.store) : null
  )
  const gitBashAvailable =
    process.platform === 'win32' ? readCachedGitBashAvailability() : undefined
  const terminalWindowsShell =
    resolveAvailableWindowsTerminalShell(
      settings?.terminalWindowsShell ?? null,
      gitBashAvailable
    ) ?? null
  const peerFingerprint = deps.agents().agentProjections.readPeerFingerprint()
  return {
    runtimeId: host.runtimeId,
    rendererGraphEpoch: window.rendererGraphEpoch,
    graphStatus: window.graphStatus,
    authoritativeWindowId: window.authoritativeWindowId,
    desktopWindowStatus: hasRenderer ? 'available' : inputs.getDesktopWindowStatus(),
    liveTabCount: deps.records().windowTabs.size,
    liveLeafCount: deps.records().leaves.size,
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
    capabilities,
    ...(degradations
      ? ({ degradations } satisfies AddedReplyField<HostStatusReply, 'degradations'>)
      : {}),
    worktreeCreateIdempotency: { dedupeTtlMs: WORKTREE_CREATE_MIN_RETENTION_MS },
    ...windowsProcessStartTimeStatus(),
    hostPlatform: process.platform,
    workspaceLineagePolicy: getWorkspaceLineagePolicy(settings),
    machineName: host.readMachineName(),
    ...(window.headlessServer
      ? ({ headlessServer: true as const } satisfies AddedReplyField<
          HostStatusReply,
          'headlessServer'
        >)
      : {}),
    ...(peerFingerprint
      ? ({ peerFingerprint } satisfies AddedReplyField<HostStatusReply, 'peerFingerprint'>)
      : {}),
    terminalWindowsShell,
    ...(gitBashAvailable !== undefined
      ? ({ gitBashAvailable } satisfies AddedReplyField<HostStatusReply, 'gitBashAvailable'>)
      : {}),
    floatingWorkspaceEnabled,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
  }
}
