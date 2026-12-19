// Treat renderer payloads as untrusted; track validates event schemas, while consent handlers narrow inputs, cap writes and derive provenance.

import { BrowserWindow, ipcMain } from 'electron'
import { consumeConsentMutationToken } from '../telemetry/burst-cap'
import type { BrowserExtensionsBannerAssignmentReply } from '../../shared/browser/extensions/browser-extensions-banner'
import { isTrustedBrowserRenderer } from './browser/browser-renderer-trust'
import { hasTrackedAgentDashboardActiveToday } from '../telemetry/agent-dashboard-active-days'
import { persistBannerAcknowledgeWithoutEmitting, setOptIn, track } from '../telemetry/client'
import { getCohortAtEmit } from '../telemetry/cohort-classifier'
import { getOnboardingCohortAtEmit } from '../telemetry/onboarding-cohort-classifier'
import { resolveConsent, type ConsentState } from '../telemetry/consent'
import type { Store } from '../persistence/loading-store/store'
import {
  isCohortExtendedEvent,
  isOnboardingEvent
} from '../../shared/telemetry/telemetry-event-classification'
import type { EventName, EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { OptInVia } from '../../shared/telemetry/schemas/telemetry-property-schemas'
import { isAgentHookConsentProfile } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AGENT_HOOK_CONSENT_RENDERER_SURFACES } from '../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'

// Derive consent provenance synchronously from pre-mutation settings.
let storeRef: Store | null = null
let bannerInitializedStore: Store | null = null

const MAIN_OWNED_TELEMETRY_EVENTS = new Set<EventName>([
  'agent_dashboard_enabled',
  'agent_hook_consent_error',
  'agent_hook_install_failed',
  'agent_hook_install_result',
  'agent_hook_profile_checked',
  'agent_token_usage_daily',
  'native_chat_picker_accepts_daily',
  'browser_extension_installed',
  'browser_extension_used',
  'browser_extensions_banner_assigned',
  'app_starred_orca',
  'codex_history_move_status',
  'codex_history_copies_cleanup',
  'codex_legacy_history_import',
  'legacy_journal_retirement',
  'chat_history_cleanup_run',
  'deleted_chats_discard',
  'daemon_adopted',
  'daemon_async_io_health',
  'daemon_audit_eligibility',
  'daemon_pty_cwd_denied',
  'daemon_pty_cwd_readable',
  'daemon_pty_cwd_denial_capture',
  'star_nag_outcome',
  'feature_interaction_usage_bucket_reached',
  'first_agent_interaction',
  'meaningful_activity_day',
  'native_chat_prompt_submitted',
  'plugin_installed',
  'ssh_remote_runtime_resolved',
  'ssh_host_server_decided',
  'ssh_host_server_conversion',
  'ssh_host_server_deploy_failed',
  'agent_share_failed',
  'ssh_host_server_move',
  'ssh_host_server_legacy_relay_bridge',
  'wsl_move',
  'wsl_move_orchestrator',
  'wsl_move_undo',
  'wsl_move_host_health',
  'wsl_usage_snapshot',
  'automatic_account_switch_attempt',
  'automatic_account_switch_continued',
  'automatic_account_switch_limit_reached',
  'automatic_account_switching_setting_changed'
])

/** Only an existing user's first notice opt-out uses first_launch_banner; derive before writing consent. */
function deriveOptInVia(store: Store, incomingOptedIn: boolean): OptInVia {
  const telemetry = store.getSettings().telemetry
  const existedBefore = telemetry?.existedBeforeTelemetryRelease === true
  const currentOptedIn = telemetry?.optedIn

  // Renderer-provided opt-in cannot forge a first-notice opt-out provenance.
  if (existedBefore && currentOptedIn === null && incomingOptedIn === false) {
    return 'first_launch_banner'
  }

  return 'settings'
}

export function registerTelemetryHandlers(store: Store): void {
  storeRef = store
  bannerInitializedStore = null

  ipcMain.handle(
    'telemetry:assignBrowserExtensionsBanner',
    async (event): Promise<BrowserExtensionsBannerAssignmentReply> => {
      if (!isTrustedBrowserRenderer(event.sender) || !storeRef) {
        return { status: 'not_ready' }
      }
      const { assignBrowserExtensionsBanner, initBrowserExtensionsBanner } =
        await import('../telemetry/browser-extensions-banner')
      if (bannerInitializedStore !== storeRef) {
        bannerInitializedStore = storeRef
        initBrowserExtensionsBanner(storeRef)
      }
      return assignBrowserExtensionsBanner()
    }
  )

  ipcMain.handle('telemetry:track', (event, name: unknown, props: unknown): boolean => {
    if (typeof name !== 'string') {
      return false
    }
    if (props !== null && props !== undefined && typeof props !== 'object') {
      return false
    }
    const eventName = name as EventName
    // Renderer IPC must not spoof outcomes reserved for main-owned events.
    if (MAIN_OWNED_TELEMETRY_EVENTS.has(eventName)) {
      return false
    }
    const isConsentPrompt =
      eventName === 'agent_hook_consent_prompt_shown' ||
      eventName === 'agent_hook_consent_prompt_action'
    if (eventName === 'agent_dashboard_active' || eventName === 'agent_hook_consent_prompt_shown') {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) {
        return false
      }
    }
    // Inject cohort only where declared; strict event schemas reject extra fields.
    let baseProps = (props ?? {}) as Record<string, unknown>
    if (isConsentPrompt) {
      const surface = baseProps.surface
      if (
        // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
        (typeof ORCA_AGENT_HOOK_CONSENT_ACTIVE !== 'undefined' &&
          !ORCA_AGENT_HOOK_CONSENT_ACTIVE) ||
        !storeRef ||
        !isAgentHookConsentProfile(storeRef.getSettings()) ||
        !AGENT_HOOK_CONSENT_RENDERER_SURFACES.some((allowed) => allowed === surface)
      ) {
        return false
      }
      // Main stamps the arm so a renderer cannot forge it.
      baseProps = {
        ...baseProps,
        agent_hook_consent_rollout_v1: 'unassigned',
        agent_hook_consent_active: true,
        host_kind: 'local'
      }
    }
    const withRepoCohort = isCohortExtendedEvent(eventName)
      ? { ...baseProps, ...getCohortAtEmit() }
      : baseProps
    const finalProps = isOnboardingEvent(eventName)
      ? { ...withRepoCohort, ...getOnboardingCohortAtEmit() }
      : withRepoCohort
    return (
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: track validates this IPC payload against its event schema before capture.
      track(eventName, finalProps as EventProps<EventName>) ||
      (eventName === 'agent_dashboard_active' && hasTrackedAgentDashboardActiveToday(finalProps))
    )
  })

  ipcMain.handle('telemetry:setOptIn', (_event, optedIn: unknown): Promise<void> | void => {
    if (typeof optedIn !== 'boolean') {
      return
    }
    // Do not consume limited mutation tokens when no store can accept the write.
    if (!storeRef) {
      return
    }
    // Why no-op: a repeat opt-out must not re-emit telemetry_opted_out or rewrite settings.
    if (!optedIn && storeRef.getSettings().telemetry?.optedIn === false) {
      return
    }
    // Why opt-in only: a rate limit must never silently keep telemetry on after the user turns it off (#45214).
    if (optedIn && !consumeConsentMutationToken()) {
      return
    }
    // Read provenance before consent mutation changes the pending-notice state.
    const via = deriveOptInVia(storeRef, optedIn)
    return setOptIn(via, optedIn)
  })

  // Privacy UI cannot directly read main's environment-based telemetry blocks.
  ipcMain.handle('telemetry:getConsentState', (): ConsentState => {
    if (!storeRef) {
      // Missing settings cannot establish enabled consent.
      return { effective: 'pending_banner' }
    }
    return resolveConsent(storeRef.getSettings())
  })

  ipcMain.handle('telemetry:acknowledgeBanner', (_event): Promise<void> | void => {
    // Silent banner acknowledgement must not emit telemetry_opted_in.
    if (!storeRef) {
      return
    }
    // Only a pending existing-user notice may silently opt in; resolved consent is immutable here.
    const telemetry = storeRef.getSettings().telemetry
    if (telemetry?.existedBeforeTelemetryRelease !== true || telemetry?.optedIn !== null) {
      return
    }
    // Silent acknowledgement also needs the disk-write mutation cap.
    if (!consumeConsentMutationToken()) {
      return
    }
    return persistBannerAcknowledgeWithoutEmitting()
  })
}
