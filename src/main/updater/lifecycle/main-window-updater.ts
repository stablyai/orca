import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { mainWindow } from '../../window/app-window-registry'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import { normalizeUpdateDelayDays } from '#shared/updater/update-delay'
import { resolveAutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import { isReleaseChannel, type ReleaseChannel } from '#shared/updater/release-channel'
import {
  getActiveTeamCapabilities,
  getActiveTeamProfileScope,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { getOrcaProfileDirectory } from '../../orca-profiles/profile-storage-paths'
import { loadUpdaterService } from '../updater-service-slot'
import {
  markUpdaterSetupRegistered,
  pendingUpdaterSetupRegistration
} from './updater-setup-registration'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { errorMessage } from '#shared/errors/error-message'
import type { PreQuitCleanupFailureMode, UpdateInstallMode } from './updater-state'
import type { UpdaterSetupOptions } from './updater-setup'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import { hasWorkingUpdateAgents } from './update-agent-activity'
import type {
  getEmergencyUpdateFloor,
  watchEmergencyUpdateFloor
} from '../releases/updater-emergency-policy'
import type { applyEmergencyUpdateFloor } from '../releases/updater-release-policy'

const UPDATER_SETUP_FALLBACK_MS = 15_000
// The cold electron-updater load must not compete with the first window's other deferred startup work.
const UPDATER_SETUP_AFTER_PAINT_MS = 3_000

// Manual checks may precede deferred setup or follow a failed one; entry points must configure first.
let pendingAutoUpdaterSetup: (() => Promise<void>) | null = null

export async function ensureAutoUpdaterConfigured(): Promise<void> {
  if (pendingAutoUpdaterSetup) {
    return pendingAutoUpdaterSetup()
  }
  if (pendingUpdaterSetupRegistration()) {
    throw new Error('Update checks require initial updater setup')
  }
}

type UpdaterSetupHooks = {
  whenReady?: Promise<void>
  prepareForSetup?: () => Promise<void>
  getProxySettings?: () => NetworkProxySettings
  getReleaseChannelOverride?: () => ReleaseChannel | null
  getUpdateDelayDays?: () => number
  areAutomaticUpdatesKnown?: () => boolean
  createBackendCheck?: UpdaterSetupOptions['createBackendCheck']
  onBeforeUpdateQuit?: () => void | Promise<void>
  onBeforeUpdateQuitFailure?: PreQuitCleanupFailureMode
  updateInstallMode?: UpdateInstallMode
  isServeMode?: boolean
  hasWorkingAgents?: () => boolean | Promise<boolean>
  isBackendMovingChat?: () => Promise<boolean>
}

type UpdaterPolicyModule = {
  applyEmergencyUpdateFloor: typeof applyEmergencyUpdateFloor
  getEmergencyUpdateFloor: typeof getEmergencyUpdateFloor
  watchEmergencyUpdateFloor: typeof watchEmergencyUpdateFloor
}

function buildUpdaterSetupOptions(
  nativeSettings: NativeSettingsProjection,
  policy: UpdaterPolicyModule,
  options?: UpdaterSetupHooks
): UpdaterSetupOptions {
  return {
    getMainWindow: mainWindow,
    getLastUpdateCheckAt: () => nativeSettings.getUI().lastUpdateCheckAt,
    createBackendCheck: options?.createBackendCheck,
    onBeforeQuit: async () => {
      try {
        await options?.onBeforeUpdateQuit?.()
      } finally {
        await nativeSettings.requestCoreWrite({ kind: 'flush-pending' })
      }
    },
    setLastUpdateCheckAt: (timestamp) => {
      void nativeSettings.requestCoreWrite({
        kind: 'ui',
        updates: { lastUpdateCheckAt: timestamp }
      })
    },
    getPendingUpdateNudgeId: () => nativeSettings.getUI().pendingUpdateNudgeId ?? null,
    getDismissedUpdateNudgeId: () => nativeSettings.getUI().dismissedUpdateNudgeId ?? null,
    setPendingUpdateNudgeId: (id) => {
      // Applying a new campaign clears the hidden card; clearing a campaign must preserve dismissal.
      if (id) {
        void nativeSettings.requestCoreWrite({
          kind: 'ui',
          updates: { pendingUpdateNudgeId: id, dismissedUpdateVersion: null }
        })
      } else {
        void nativeSettings.requestCoreWrite({
          kind: 'ui',
          updates: { pendingUpdateNudgeId: null }
        })
      }
    },
    setDismissedUpdateNudgeId: (id) => {
      void nativeSettings.requestCoreWrite({ kind: 'ui', updates: { dismissedUpdateNudgeId: id } })
    },
    getReleaseChannelOverride: () => {
      if (options?.getReleaseChannelOverride) {
        return options.getReleaseChannelOverride()
      }
      const override = nativeSettings.getUI().releaseChannelOverride
      return isReleaseChannel(override) ? override : null
    },
    getTeamUpdatePolicy: () =>
      policy.applyEmergencyUpdateFloor(
        getActiveTeamCapabilities()?.teamPolicy,
        policy.getEmergencyUpdateFloor(),
        app.getVersion()
      ),
    onTeamUpdatePolicyChanged: (listener) => {
      const syncEmergencyFloor = policy.watchEmergencyUpdateFloor(listener)
      const syncPolicies = (): void => {
        syncEmergencyFloor(getActiveTeamCapabilities() !== undefined)
        listener()
      }
      const unsubscribe = onTeamCapabilitiesInvalidated(syncPolicies)
      syncPolicies()
      app.once('will-quit', () => {
        unsubscribe()
        syncEmergencyFloor(false)
      })
    },
    teamRestart: {
      scope: () => {
        const scope = getActiveTeamProfileScope()
        return (
          scope && {
            file: join(
              getOrcaProfileDirectory(scope.profileId, scope.root),
              'required-orca-update.json'
            ),
            accountId: scope.userId
          }
        )
      },
      hasWorkingAgents: options?.hasWorkingAgents ?? (() => false),
      isBackendMovingChat: options?.isBackendMovingChat
    },
    getUpdateDelayDays: () =>
      options?.getUpdateDelayDays
        ? options.getUpdateDelayDays()
        : normalizeUpdateDelayDays(nativeSettings.getSettings().updateDelayDays),
    getAutomaticUpdateMode: () => resolveAutomaticUpdateMode(nativeSettings.getSettings()),
    getAutomaticUpdates: () => resolveAutomaticUpdateMode(nativeSettings.getSettings()) === 'auto',
    areAutomaticUpdatesKnown: options?.areAutomaticUpdatesKnown,
    onBeforeQuitFailure: options?.onBeforeUpdateQuitFailure,
    installMode: options?.updateInstallMode
  }
}

async function setupAutoUpdaterWithAppProxy(
  mainWindow: BrowserWindow | null,
  nativeSettings: NativeSettingsProjection,
  options?: UpdaterSetupHooks
): Promise<void> {
  if (options?.prepareForSetup) {
    await options.prepareForSetup()
  }
  const [
    updaterService,
    { applyProxyToElectronUpdaterSession },
    { getEmergencyUpdateFloor, watchEmergencyUpdateFloor },
    { applyEmergencyUpdateFloor }
  ] = await Promise.all([
    loadUpdaterService(),
    import('./electron-updater-proxy-session'),
    import('../releases/updater-emergency-policy'),
    import('../releases/updater-release-policy')
  ])
  // Seed the policy without creating a Chromium partition until a check passes preflight.
  void applyProxyToElectronUpdaterSession(
    options?.getProxySettings?.() ?? nativeSettings.getSettings()
  )
  // A window closed meanwhile is dropped; the updater reaches later windows through getMainWindow.
  updaterService.setupAutoUpdater(
    mainWindow?.isDestroyed() ? null : mainWindow,
    buildUpdaterSetupOptions(
      nativeSettings,
      { applyEmergencyUpdateFloor, getEmergencyUpdateFloor, watchEmergencyUpdateFloor },
      {
        ...options,
        updateInstallMode:
          options?.updateInstallMode ??
          (options?.isServeMode !== undefined
            ? updaterService.resolveUpdateInstallMode(options.isServeMode)
            : undefined)
      }
    )
  )
}

/** Headless serve has no window-driven setup; defer the slow require past readiness so remote updater support becomes available (#22261). */
export function setupHeadlessServeAutoUpdater(
  nativeSettings: NativeSettingsProjection,
  runtime: { parts: { host: Pick<RuntimeHostPart, 'getAgentStatusSnapshotFn'> } },
  options: UpdaterSetupHooks
): void {
  setImmediate(() => {
    void setupAutoUpdaterWithAppProxy(null, nativeSettings, {
      ...options,
      hasWorkingAgents: () =>
        hasWorkingUpdateAgents(runtime.parts.host.getAgentStatusSnapshotFn?.() ?? [])
    })
      .then(() => {
        markUpdaterSetupRegistered()
        logStartupMilestone('updater-setup-done')
      })
      .catch((error: unknown) => {
        console.warn('[serve] updater setup failed:', errorMessage(error))
      })
  })
}

export function scheduleMainWindowAutoUpdaterSetup(
  mainWindow: BrowserWindow,
  nativeSettings: NativeSettingsProjection,
  options?: UpdaterSetupHooks
): void {
  // Cold Windows/Defender makes electron-updater require slow (#7225); defer past paint, with a timer for crash-looping renderers.
  let updaterSetupFallback: ReturnType<typeof setTimeout> | null = null
  let updaterSetupAfterPaint: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let deferredTimerStarted = false
  const clearSetupTimers = (): void => {
    disposed = true
    clearTimeout(updaterSetupFallback ?? undefined)
    clearTimeout(updaterSetupAfterPaint ?? undefined)
    updaterSetupFallback = null
    updaterSetupAfterPaint = null
  }
  const clearDeferredSetup = (): void => {
    clearSetupTimers()
    app.removeListener('will-quit', clearSetupTimers)
    if (pendingAutoUpdaterSetup === setupAutoUpdaterDeferred) {
      pendingAutoUpdaterSetup = null
    }
  }
  const setupAutoUpdaterDeferred = memoizeSuccessfulLoad(() =>
    setupAutoUpdaterWithAppProxy(mainWindow, nativeSettings, options).then(() => {
      logStartupMilestone('updater-setup-done')
      clearDeferredSetup()
    })
  )
  const triggerDeferredSetup = (label: 'deferred' | 'fallback'): void => {
    if (disposed || setupAutoUpdaterDeferred.peek()) {
      return
    }
    if (!options?.whenReady) {
      void setupAutoUpdaterDeferred().catch((error: unknown) => {
        console.warn(`[updater] ${label} setup failed:`, error)
      })
      return
    }
    if (deferredTimerStarted) {
      return
    }
    deferredTimerStarted = true
    void options.whenReady
      .then(() => {
        if (disposed || setupAutoUpdaterDeferred.peek()) {
          return
        }
        return setupAutoUpdaterDeferred()
      })
      .catch((error: unknown) => {
        deferredTimerStarted = false
        console.warn(`[updater] ${label} setup failed:`, error)
      })
  }
  pendingAutoUpdaterSetup = setupAutoUpdaterDeferred
  markUpdaterSetupRegistered()
  // will-quit fires only once no handler canceled the quit; a canceled quit keeps setup scheduled.
  app.once('will-quit', clearSetupTimers)
  mainWindow.once('ready-to-show', () => {
    if (setupAutoUpdaterDeferred.peek()) {
      return
    }
    updaterSetupAfterPaint = setTimeout(() => {
      updaterSetupAfterPaint = null
      triggerDeferredSetup('deferred')
    }, UPDATER_SETUP_AFTER_PAINT_MS)
    updaterSetupAfterPaint.unref?.()
  })
  // A closed macOS window leaves the app running; pending timers still set up the updater without a window.
  updaterSetupFallback = setTimeout(() => {
    updaterSetupFallback = null
    triggerDeferredSetup('fallback')
  }, UPDATER_SETUP_FALLBACK_MS)
  updaterSetupFallback.unref?.()
}
