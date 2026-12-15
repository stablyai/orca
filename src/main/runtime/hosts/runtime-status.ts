import * as host from '../host-runtime-capabilities'
import {
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY,
  BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_HEADLESS_RUNTIME_CAPABILITY,
  BROWSER_IDENTITY_RUNTIME_CAPABILITY,
  BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { PAGE_HOSTING_RUNTIME_CAPABILITIES } from '../../../shared/browser/runtime/page-hosting-runtime-capabilities'
import { isBrowserEngineSidecarLaunch } from '../rpc/callers/browser-engine-sidecar-launch'
import {
  hasTopoServerSignInInstalled,
  topoAccountRuntimeCapabilities
} from '../../topo-profiles/topo-server-sign-in-slot'
import {
  googleRuntimeCapabilities,
  hasGoogleConnectInstalled
} from '../../google/google-connect-slot'
import {
  runtimeBrowserCommandsFactoryIsHeadless,
  runtimeBrowserCommandsFactorySupportsEngineCapability,
  runtimeBrowserEngineIdentity,
  runtimeBrowserCommandsFactorySupportsClientHosting,
  runtimeBrowserCommandsFactoryLimitsClientPagesToDefaultProfile,
  runtimeBrowserUnavailableCause
} from '../browser/installation/runtime-browser-commands-factory'
import { isBrowserIdentityModeStoreInitialized } from '../../browser/identity/mode/browser-identity-mode-store'
import {
  TOPO_E2E_WSL_MOVE_DESTINATION_ENV,
  servesLocalWslMigrationSource
} from '../../topod/migration/topod-migration-wsl-destination'
import { TOPOD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/topod-runtime-capabilities'
import { advertisedTopodMigrationDestinationCapabilities } from '../../topod/migration/topod-migration-destination-capabilities'
import {
  MOBILE_HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY,
  USAGE_POLLER_REQUIRED_CAPABILITIES
} from '../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { hostAccountSignInRunsOn } from '../agent-session/environment/host-account-sign-in-flows'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_CAPABILITIES,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/remote-runtime/protocol/protocol-version'

import {
  MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY,
  MANAGED_SERVER_RUNTIME_CAPABILITY,
  REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY
} from '../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY,
  TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY
} from '../../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import type { RuntimeDegradation } from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'

import {
  type RuntimeStatus,
  BROWSER_UNAVAILABLE_ERROR_CODE,
  browserUnavailableMessage
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  TERMINAL_PERSISTENCE_DEGRADATION_CAPABILITY,
  TERMINAL_PERSISTENCE_UNAVAILABLE_CODE,
  TERMINAL_PERSISTENCE_UNAVAILABLE_MESSAGE
} from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../shared/mobile-web-bundle/mobile-web-bundle-capability'
import { hasValidBundledMobileWebBundle } from '../rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import { runtimeTerminalDegradation } from '../terminal/launch/native-terminal-availability'
import { isWindowsProcessStartTimeAvailable } from '../../windows/windows-process-table'
import { WORKTREE_CREATE_MIN_RETENTION_MS } from '../workspaces/creation/worktree-create-idempotency'

import { MACHINE_NAME_PUBLISH_WAIT_MS } from './platform-probe/runtime-machine-name'
import { getManagedServerActions } from './management/managed-server-actions-registry'
import { isRemoteServerUpdaterConfigured } from './management/remote-server-updater'
import * as update from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { getRecipeVmWaker } from '../workspaces/sleep/recipe-vm-waker-registry'
import { HOST_RECIPE_VM_WAKE_CAPABILITY } from '../../../shared/remote-runtime/recipe-vm-wake'
import {
  isDesktopBrowserBridgeHostEnabled,
  peekDesktopBrowserBridgeRegistry
} from '../desktop-browser-bridge/desktop-browser-bridge-registry'
import { peekBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { hasActivePairedPageHost } from '../browser-host/leases/browser-host-lease-controllers'
import { peekBrowserHostRequestRegistry } from '../browser-host/leases/browser-host-request-registry'
import { DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { darkSwitchRuntimeCapabilities } from '../construction/dark-switch-runtime-capabilities'
import { supportsDurableTerminalPromptDelivery } from '../terminal/input/durable-terminal-prompt-delivery-support'
import { RuntimeWorkspaceChangeEvents } from '../workspaces/catalog/runtime-workspace-change-events'
import { BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY } from '../../../shared/bots/bot-item-version-capability'
import { resolveAvailableWindowsTerminalShell } from '../../../shared/shell/launch/windows-terminal-shell'
import { readCachedGitBashAvailability } from '../../pty/shell-startup/git-bash'

export abstract class TopoRuntimeWithGetStatus extends RuntimeWorkspaceChangeEvents {
  private cachedCapabilitiesMask = -1
  private cachedCapabilities: NonNullable<RuntimeStatus['capabilities']> | null = null

  /** Graph readiness alone, for the small liveness probe a restarting CLI polls. */
  getGraphStatus(): RuntimeStatus['graphStatus'] {
    return this.graphStatus
  }

  getStatus(): RuntimeStatus {
    // Advertise screencast for renderer/offscreen backends; headless ownership prevents client-local fallback.
    const hasRenderer = Boolean(this.hasAuthoritativeWindow())
    const hasOffscreen = !hasRenderer && Boolean(this.offscreenBrowserBackend)
    const hasHeadlessCommands = runtimeBrowserCommandsFactoryIsHeadless()
    const canBrowse = hasRenderer || hasOffscreen
    const canHostClientPages = runtimeBrowserCommandsFactorySupportsClientHosting()
    const clientPagesTakeAnyProfile =
      !runtimeBrowserCommandsFactoryLimitsClientPagesToDefaultProfile()
<<<<<<< HEAD
    const supportsGoogleCookieClear = runtimeBrowserCommandsFactorySupportsEngineCapability(
      BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY
    )
    const supportsProfileCookieClear = runtimeBrowserCommandsFactorySupportsEngineCapability(
      BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY
    )
    const disableSharedControl = process.env.TOPO_E2E_DISABLE_RUNTIME_SHARED_CONTROL === '1'
    const disablePairedParking = process.env.TOPO_E2E_DISABLE_PAIRED_TERMINAL_PARKING === '1'
=======
    const engineHas = runtimeBrowserCommandsFactorySupportsEngineCapability
    const supportsGoogleCookieClear = engineHas(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    const supportsProfileCookieClear = engineHas(BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY)
    const supportsEngineScreencast = engineHas(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY)
    const localStreamSidecar = canBrowse && isBrowserEngineSidecarLaunch()
    const disableSharedControl = process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL === '1'
    const disablePairedParking = process.env.ORCA_E2E_DISABLE_PAIRED_TERMINAL_PARKING === '1'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    const disableAuthSessionTabs =
      process.env.TOPO_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY === '1'
    const durablePromptDelivery = supportsDurableTerminalPromptDelivery()
    const remoteUpdater = isRemoteServerUpdaterConfigured()
    const hasUsageRateLimits = this.getUsageRateLimits() !== null
    const hostAccountSignIn = hostAccountSignInRunsOn(process.platform)
    const hasBrowserIdentity =
      isBrowserIdentityModeStoreInitialized() || Boolean(runtimeBrowserEngineIdentity())
    const localWslSource = servesLocalWslMigrationSource()
    const wslMovedPaneHistory =
      localWslSource || process.env[TOPO_E2E_WSL_MOVE_DESTINATION_ENV] === '1'
    const hasTopoAccount = hasTopoServerSignInInstalled()
    const hasGoogleConnect = hasGoogleConnectInstalled()
    const hasManagedServer = Boolean(getManagedServerActions())
    const hasRecipeVmWaker = Boolean(getRecipeVmWaker())
    const desktopBrowserBridge = isDesktopBrowserBridgeHostEnabled()
    const olderUnreadHost = process.env.TOPO_E2E_OLDER_UNREAD_HOST === '1'
    const mobileWebBundle = hasValidBundledMobileWebBundle()

    const settings = this.store?.getSettings?.()
    const floatingWorkspaceEnabled = settings?.floatingTerminalEnabled === true
    // Renderer-backed floating browser tabs mount only while the floating panel setting is enabled.
    const supportsFloatingWorkspaceBrowser = hasRenderer
      ? floatingWorkspaceEnabled
      : hasOffscreen || hasHeadlessCommands || canHostClientPages
    const autoUpdate = host.supportsAgentCliAutoUpdate()
    const capabilitiesMask =
      (autoUpdate ? 1 << 27 : 0) |
      (hasRenderer ? 1 : 0) |
      (hasOffscreen ? 1 << 1 : 0) |
      (hasHeadlessCommands ? 1 << 2 : 0) |
      (canHostClientPages ? 1 << 3 : 0) |
      (supportsGoogleCookieClear ? 1 << 4 : 0) |
      (supportsProfileCookieClear ? 1 << 5 : 0) |
      (disableSharedControl ? 1 << 6 : 0) |
      (disablePairedParking ? 1 << 7 : 0) |
      (disableAuthSessionTabs ? 1 << 8 : 0) |
      (durablePromptDelivery ? 1 << 9 : 0) |
      (remoteUpdater ? 1 << 10 : 0) |
      (hasUsageRateLimits ? 1 << 11 : 0) |
      (hostAccountSignIn ? 1 << 12 : 0) |
      (hasBrowserIdentity ? 1 << 13 : 0) |
      (localWslSource ? 1 << 14 : 0) |
      (wslMovedPaneHistory ? 1 << 15 : 0) |
      (hasTopoAccount ? 1 << 16 : 0) |
      (hasGoogleConnect ? 1 << 17 : 0) |
      (hasManagedServer ? 1 << 18 : 0) |
      (hasRecipeVmWaker ? 1 << 19 : 0) |
      (desktopBrowserBridge ? 1 << 20 : 0) |
      (olderUnreadHost ? 1 << 21 : 0) |
      (mobileWebBundle ? 1 << 22 : 0) |
      (clientPagesTakeAnyProfile ? 1 << 23 : 0) |
      (floatingWorkspaceEnabled ? 1 << 24 : 0) |
      (supportsEngineScreencast ? 1 << 25 : 0) |
      (localStreamSidecar ? 1 << 26 : 0)

    let capabilities = this.cachedCapabilities
    if (capabilities === null || capabilitiesMask !== this.cachedCapabilitiesMask) {
      capabilities = RUNTIME_CAPABILITIES.filter(
        (capability) =>
          // The browser engine (an topod's sidecar app may be older) holds the profiles these clear.
          (capability !== BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY || supportsGoogleCookieClear) &&
          (capability !== BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY || supportsProfileCookieClear) &&
          (capability !== BROWSER_SCREENCAST_RUNTIME_CAPABILITY ||
            canBrowse ||
            supportsEngineScreencast) &&
          // Out-of-process sidecar engines do not report navigation history flags; keep client arrows enabled.
          (capability !== BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY || canBrowse) &&
          (capability !== BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY || canHostClientPages) &&
          // A host whose client pages all take Default cannot apply a Profile switch; hide the submenu.
          (capability !== BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY ||
            clientPagesTakeAnyProfile) &&
          (capability !== BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY ||
            canBrowse ||
            hasHeadlessCommands ||
            canHostClientPages) &&
          (capability !== BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY ||
            supportsFloatingWorkspaceBrowser) &&
          // Nested-runtime E2E exercises legacy transport without maintaining an old binary.
          (!disableSharedControl || capability !== REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY) &&
          (!disablePairedParking || capability !== TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY) &&
          (!disableAuthSessionTabs ||
            capability !== SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY) &&
          (capability !== TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY || durablePromptDelivery) &&
          (capability !== update.REMOTE_SERVER_UPDATE_CAPABILITY || remoteUpdater) &&
          (capability !== update.REMOTE_SERVER_UPDATE_PINNED_CAPABILITY || remoteUpdater) &&
          // Only hosts running their own usage poller can consume saved keys or spend Claude resets.
          (hasUsageRateLimits || !USAGE_POLLER_REQUIRED_CAPABILITIES.has(capability)) &&
          (capability !== MOBILE_HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY || hostAccountSignIn)
      )
<<<<<<< HEAD
      capabilities.push(BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY)
      if (hasOffscreen || hasHeadlessCommands) {
        capabilities.push(BROWSER_HEADLESS_RUNTIME_CAPABILITY)
      }
      // Only initialized identity stores can serve this process-wide, pre-ready mode; topod serves its engine's.
      if (hasBrowserIdentity) {
        capabilities.push(BROWSER_IDENTITY_RUNTIME_CAPABILITY)
      }
      // Only the daemon inside a distro can receive that distro's projects.
      if (localWslSource) {
        capabilities.push(TOPOD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY)
      }
      // Advertise only installed blob kinds; senders refuse unsupported kinds instead of silently losing staged data.
      capabilities.push(...advertisedTopodMigrationDestinationCapabilities())
      if (canBrowse) {
        capabilities.push(...PAGE_HOSTING_RUNTIME_CAPABILITIES)
      }
      // Only an offscreen page swap keeps its viewers' streams; a window's webview remount does not yet.
      if (hasOffscreen) {
        capabilities.push(BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY)
      }
      capabilities.push(
        ...(hasTopoAccount ? topoAccountRuntimeCapabilities() : []),
=======
      capabilities.push(
        ...(autoUpdate ? [host.AGENT_CLI_AUTO_UPDATE_CAPABILITY] : []),
        BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY,
        ...(hasOffscreen || hasHeadlessCommands ? [BROWSER_HEADLESS_RUNTIME_CAPABILITY] : []),
        // Only initialized identity stores can serve this process-wide, pre-ready mode; orcad serves its engine's.
        ...(hasBrowserIdentity ? [BROWSER_IDENTITY_RUNTIME_CAPABILITY] : []),
        // Only the daemon inside a distro can receive that distro's projects.
        ...(localWslSource ? [ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY] : []),
        // Advertise only installed blob kinds; senders refuse unsupported kinds instead of silently losing staged data.
        ...advertisedOrcadMigrationDestinationCapabilities(),
        ...(canBrowse ? PAGE_HOSTING_RUNTIME_CAPABILITIES : []),
        // Only an offscreen page swap keeps its viewers' streams; a window's webview remount does not yet.
        ...(hasOffscreen ? [BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY] : []),
        ...(localStreamSidecar ? [BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY] : []),
        ...(hasOrcaAccount ? orcaAccountRuntimeCapabilities() : []),
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
        ...(hasGoogleConnect ? googleRuntimeCapabilities() : []),
        ...(hasManagedServer
          ? [MANAGED_SERVER_RUNTIME_CAPABILITY, MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY]
          : []),
        ...(hasRecipeVmWaker ? [HOST_RECIPE_VM_WAKE_CAPABILITY] : []),
        ...(desktopBrowserBridge ? [DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY] : []),
        ...darkSwitchRuntimeCapabilities(),
        // Dev/serve installs may lack or have a partial out/mobile-web; advertise only when manifest.json validates.
        ...(mobileWebBundle ? [MOBILE_WEB_BUNDLE_CAPABILITY] : [])
      )
      Object.freeze(capabilities)
      this.cachedCapabilitiesMask = capabilitiesMask
      this.cachedCapabilities = capabilities
    }

    // TEMPORARY compatibility field: older clients otherwise re-probe WSL capabilities indefinitely.
    const windowsProcessStartTimeAvailable =
      process.platform === 'win32' && isWindowsProcessStartTimeAvailable()
    // Report the actual failure so operators are not told to fix already-correct configuration.
    const rawCause = canBrowse || hasHeadlessCommands ? null : runtimeBrowserUnavailableCause()
    const leases =
      rawCause?.reason === 'unconfigured' ? peekBrowserHostLeaseRegistry(this) : undefined
    const hasPairedDesktopBrowser =
      rawCause?.reason === 'unconfigured' &&
      (Boolean(peekBrowserHostRequestRegistry(this)?.hasVolunteer()) ||
        (leases !== undefined && hasActivePairedPageHost(leases) === true) ||
        (desktopBrowserBridge && Boolean(peekDesktopBrowserBridgeRegistry(this)?.hasAttachment())))
    const cause = hasPairedDesktopBrowser ? null : rawCause
    const terminalDegradation = runtimeTerminalDegradation()
    const persistentPtysUnavailable = !this.canRecoverPersistentLocalPtysFn()
    let degradations: RuntimeDegradation[] | undefined
    if (cause || terminalDegradation || persistentPtysUnavailable) {
      degradations = []
      if (cause) {
        degradations.push({
          code: BROWSER_UNAVAILABLE_ERROR_CODE,
          capability: BROWSER_HEADLESS_RUNTIME_CAPABILITY,
          message: browserUnavailableMessage(cause.reason, cause.detail),
          reason: cause.reason,
          ...(cause.detail ? { detail: cause.detail } : {})
        })
      }
      if (terminalDegradation) {
        degradations.push(terminalDegradation)
      }
      // Hosts that never wire this check default to true and claim nothing.
      if (persistentPtysUnavailable) {
        degradations.push({
          code: TERMINAL_PERSISTENCE_UNAVAILABLE_CODE,
          capability: TERMINAL_PERSISTENCE_DEGRADATION_CAPABILITY,
          message: TERMINAL_PERSISTENCE_UNAVAILABLE_MESSAGE
        })
      }
    }
    const gitBashAvailable =
      process.platform === 'win32' ? readCachedGitBashAvailability() : undefined
    const terminalWindowsShell =
      resolveAvailableWindowsTerminalShell(
        settings?.terminalWindowsShell ?? null,
        gitBashAvailable
      ) ?? null
    return {
      runtimeId: this.runtimeId,
      rendererGraphEpoch: this.rendererGraphEpoch,
      graphStatus: this.graphStatus,
      authoritativeWindowId: this.authoritativeWindowId,
      desktopWindowStatus: hasRenderer ? 'available' : this.getDesktopWindowStatusFn(),
      liveTabCount: this.tabs.size,
      liveLeafCount: this.leaves.size,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
      capabilities,
      ...(degradations ? { degradations } : {}),
      worktreeCreateIdempotency: { dedupeTtlMs: WORKTREE_CREATE_MIN_RETENTION_MS },
      ...(windowsProcessStartTimeAvailable ? { windowsProcessStartTimeAvailable } : {}),
      hostPlatform: process.platform,
      machineName: this.readMachineName(),
      terminalWindowsShell,
      ...(gitBashAvailable !== undefined ? { gitBashAvailable } : {}),
      floatingWorkspaceEnabled,
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
    }
  }

  readMachineName(): string {
    return this.machineName.read()
  }

  readPairedDeviceName(deviceId: string): string | null {
    return this.getPairedDeviceNameFn(deviceId)
  }

  /** Bound machine-name lookup; slow lookups temporarily publish hostname, then their result on the next read. */
  machineNameReady(): Promise<void> {
    return this.machineName.readyWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
  }
}
