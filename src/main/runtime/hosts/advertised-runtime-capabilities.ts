import { isWindowsProcessStartTimeAvailable } from '../../windows/windows-process-table'
import type { RuntimeKey } from '../construction/runtime-key'
import * as host from '../host-runtime-capabilities'
import {
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY,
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
  hasOrcaServerSignInInstalled,
  orcaAccountRuntimeCapabilities
} from '../../orca-profiles/orca-server-sign-in-slot'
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
  ORCA_E2E_WSL_MOVE_DESTINATION_ENV,
  servesLocalWslMigrationSource
} from '../../orcad/migration/orcad-migration-wsl-destination'
import { ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { advertisedOrcadMigrationDestinationCapabilities } from '../../orcad/migration/orcad-migration-destination-capabilities'
import {
  MOBILE_HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY,
  USAGE_POLLER_REQUIRED_CAPABILITIES
} from '../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { hostAccountSignInRunsOn } from '../agent-session/environment/host-account-sign-in-flows'
import { RUNTIME_CAPABILITIES } from '../../../shared/remote-runtime/protocol/protocol-version'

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
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../shared/mobile-web-bundle/mobile-web-bundle-capability'
import { hasValidBundledMobileWebBundle } from '../rpc/methods/mobile-delivery/bundled-mobile-web-bundle'

import { getManagedServerActions } from './management/managed-server-actions-registry'
import { isRemoteServerUpdaterConfigured } from './management/remote-server-updater'
import * as update from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { getRecipeVmWaker } from '../workspaces/sleep/recipe-vm-waker-registry'
import { HOST_RECIPE_VM_WAKE_CAPABILITY } from '../../../shared/remote-runtime/recipe-vm-wake'
import { HOST_WSL_RECONNECT_CAPABILITY } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-reconnect-request'
import { getWslHostPhoneGate } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import {
  isDesktopBrowserBridgeHostEnabled,
  peekDesktopBrowserBridgeRegistry
} from '../desktop-browser-bridge/desktop-browser-bridge-registry'
import type { BrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry'
import { hasActivePairedPageHost } from '../browser-host/leases/browser-host-lease-controllers'
import { peekBrowserHostRequestRegistry } from '../browser-host/leases/browser-host-request-registry'
import { DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { sharedHostOneLinkOn } from '../../bots/team-share/shared-host-one-link-switch'
import { RELAY_LINK_LANES_CAPABILITY } from '../../../shared/remote-runtime/protocol/relay-link-lanes'
import { darkSwitchRuntimeCapabilities } from '../construction/dark-switch-runtime-capabilities'
import { supportsDurableTerminalPromptDelivery } from '../terminal/input/durable-terminal-prompt-delivery-support'
import { BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY } from '../../../shared/bots/items/bot-item-version-capability'

type Capabilities = NonNullable<RuntimeStatus['capabilities']>

/** What only the runtime knows of itself; the rest of a capability answer comes from installed slots. */
type AdvertisedCapabilityFacts = {
  hasRenderer: boolean
  hasOffscreen: boolean
  hasUsageRateLimits: boolean
  floatingWorkspaceEnabled: boolean
  /** Whether this host asks before touching agent CLIs. */
  consent: boolean
}

/** The capability list this host advertises, rebuilt only when an input it depends on changes. */
export class AdvertisedRuntimeCapabilities {
  private mask = -1
  private streamedFind = false
  private tabProfileSwitch = false
  private sourceCookieRead = false
  private capabilities: Capabilities | null = null

  read(facts: AdvertisedCapabilityFacts): Capabilities {
    const { hasRenderer, hasOffscreen, hasUsageRateLimits, floatingWorkspaceEnabled, consent } =
      facts
    const hasHeadlessCommands = runtimeBrowserCommandsFactoryIsHeadless()
    const canBrowse = hasRenderer || hasOffscreen
    const canHostClientPages = runtimeBrowserCommandsFactorySupportsClientHosting()
    const clientPagesTakeAnyProfile =
      !runtimeBrowserCommandsFactoryLimitsClientPagesToDefaultProfile()
    const engineHas = runtimeBrowserCommandsFactorySupportsEngineCapability
    const supportsGoogleCookieClear = engineHas(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    const supportsProfileCookieClear = engineHas(BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY)
    const supportsSourceCookieRead = engineHas(BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY)
    const supportsEngineScreencast = engineHas(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY)
    // orcad's pages live in its sidecar app, which may be too old to search them.
    const supportsStreamedFind =
      !canBrowse && supportsEngineScreencast && engineHas(BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY)
    // orcad's sidecar app may be too old to switch; a desktop between windows also cannot browse, so require headless.
    const supportsTabProfileSwitch =
      hasOffscreen ||
      (hasHeadlessCommands && engineHas(BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY))
    const localStreamSidecar = canBrowse && isBrowserEngineSidecarLaunch()
    const disableSharedControl = process.env.ORCA_E2E_DISABLE_RUNTIME_SHARED_CONTROL === '1'
    const disablePairedParking = process.env.ORCA_E2E_DISABLE_PAIRED_TERMINAL_PARKING === '1'
    const disableAuthSessionTabs =
      process.env.ORCA_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY === '1'
    const durablePromptDelivery = supportsDurableTerminalPromptDelivery()
    const remoteUpdater = isRemoteServerUpdaterConfigured()
    const hostAccountSignIn = hostAccountSignInRunsOn(process.platform)
    const hasBrowserIdentity =
      isBrowserIdentityModeStoreInitialized() || Boolean(runtimeBrowserEngineIdentity())
    const localWslSource = servesLocalWslMigrationSource()
    const wslMovedPaneHistory =
      localWslSource || process.env[ORCA_E2E_WSL_MOVE_DESTINATION_ENV] === '1'
    const hasOrcaAccount = hasOrcaServerSignInInstalled()
    const hasGoogleConnect = hasGoogleConnectInstalled()
    const hasManagedServer = Boolean(getManagedServerActions())
    const hasRecipeVmWaker = Boolean(getRecipeVmWaker())
    const reconnectsWslHosts = getWslHostPhoneGate() !== null
    const desktopBrowserBridge = isDesktopBrowserBridgeHostEnabled()
    const olderUnreadHost = process.env.ORCA_E2E_OLDER_UNREAD_HOST === '1'
    const mobileWebBundle = hasValidBundledMobileWebBundle()
    const linkLanes = sharedHostOneLinkOn()

    // Renderer-backed floating browser tabs mount only while the floating panel setting is enabled.
    const supportsFloatingWorkspaceBrowser = hasRenderer
      ? floatingWorkspaceEnabled
      : hasOffscreen || hasHeadlessCommands || canHostClientPages
    const autoUpdate = host.supportsAgentCliAutoUpdate()
    const capabilitiesMask =
      host.cliCapabilityMask(consent, autoUpdate) |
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
      (hasOrcaAccount ? 1 << 16 : 0) |
      (hasGoogleConnect ? 1 << 17 : 0) |
      (hasManagedServer ? 1 << 18 : 0) |
      (hasRecipeVmWaker ? 1 << 19 : 0) |
      (desktopBrowserBridge ? 1 << 20 : 0) |
      (olderUnreadHost ? 1 << 21 : 0) |
      (mobileWebBundle ? 1 << 22 : 0) |
      (clientPagesTakeAnyProfile ? 1 << 23 : 0) |
      (floatingWorkspaceEnabled ? 1 << 24 : 0) |
      (supportsEngineScreencast ? 1 << 25 : 0) |
      (localStreamSidecar ? 1 << 26 : 0) |
      // cliCapabilityMask holds bits 27 to 29. All 32 bits are used, so the next input needs its own key.
      (linkLanes ? 1 << 30 : 0) |
      (reconnectsWslHosts ? 1 << 31 : 0)

    let capabilities = this.capabilities
    if (
      capabilities === null ||
      capabilitiesMask !== this.mask ||
      supportsStreamedFind !== this.streamedFind ||
      supportsTabProfileSwitch !== this.tabProfileSwitch ||
      supportsSourceCookieRead !== this.sourceCookieRead
    ) {
      capabilities = RUNTIME_CAPABILITIES.filter(
        (capability) =>
          // The browser engine (an orcad's sidecar app may be older) holds the profiles these clear.
          (capability !== BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY || supportsGoogleCookieClear) &&
          (capability !== BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY || supportsProfileCookieClear) &&
          (capability !== BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY ||
            supportsSourceCookieRead) &&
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
      capabilities.push(
        ...(consent && autoUpdate ? ['agent-cli-receipts.v1'] : []),
        ...(consent ? [host.AGENT_CLI_CONSENT_CAPABILITY] : []),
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
        ...(supportsStreamedFind ? [BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY] : []),
        // Only an offscreen page swap keeps its viewers' streams; a window's webview remount does not yet.
        ...(supportsTabProfileSwitch ? [BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY] : []),
        ...(localStreamSidecar ? [BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY] : []),
        ...(hasOrcaAccount ? orcaAccountRuntimeCapabilities() : []),
        ...(hasGoogleConnect ? googleRuntimeCapabilities() : []),
        ...(hasManagedServer
          ? [MANAGED_SERVER_RUNTIME_CAPABILITY, MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY]
          : []),
        ...(hasRecipeVmWaker ? [HOST_RECIPE_VM_WAKE_CAPABILITY] : []),
        ...(reconnectsWslHosts ? [HOST_WSL_RECONNECT_CAPABILITY] : []),
        ...(desktopBrowserBridge ? [DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY] : []),
        ...darkSwitchRuntimeCapabilities(),
        ...(linkLanes ? [RELAY_LINK_LANES_CAPABILITY] : []),
        // Dev/serve installs may lack or have a partial out/mobile-web; advertise only when manifest.json validates.
        ...(mobileWebBundle ? [MOBILE_WEB_BUNDLE_CAPABILITY] : [])
      )
      Object.freeze(capabilities)
      this.mask = capabilitiesMask
      this.streamedFind = supportsStreamedFind
      this.tabProfileSwitch = supportsTabProfileSwitch
      this.sourceCookieRead = supportsSourceCookieRead
      this.capabilities = capabilities
    }
    return capabilities
  }
}

/** Why this host has no browser; null while it has one, or while a paired desktop hosts its pages. */
export function hostBrowserUnavailableCause(
  runtime: RuntimeKey,
  hostLeases: BrowserHostLeaseRegistry,
  canBrowse: boolean
): ReturnType<typeof runtimeBrowserUnavailableCause> | null {
  // Report the actual failure so operators are not told to fix already-correct configuration.
  const rawCause =
    canBrowse || runtimeBrowserCommandsFactoryIsHeadless() ? null : runtimeBrowserUnavailableCause()
  const hasPairedDesktopBrowser =
    rawCause?.reason === 'unconfigured' &&
    (Boolean(peekBrowserHostRequestRegistry(runtime)?.hasVolunteer()) ||
      hasActivePairedPageHost(hostLeases) === true ||
      (isDesktopBrowserBridgeHostEnabled() &&
        Boolean(peekDesktopBrowserBridgeRegistry(runtime)?.hasAttachment())))
  return hasPairedDesktopBrowser ? null : rawCause
}

/** TEMPORARY compatibility field: older clients otherwise re-probe WSL capabilities indefinitely. */
export function windowsProcessStartTimeStatus(): Pick<
  RuntimeStatus,
  'windowsProcessStartTimeAvailable'
> {
  const windowsProcessStartTimeAvailable =
    process.platform === 'win32' && isWindowsProcessStartTimeAvailable()
  return windowsProcessStartTimeAvailable ? { windowsProcessStartTimeAvailable } : {}
}
