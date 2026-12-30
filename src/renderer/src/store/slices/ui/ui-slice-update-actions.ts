import { requestUpdateRestart } from '@/app-shell/updates/request-update-restart'
import type { UISlice } from './ui-slice-contract'
import { reconcileRetainedUpdateTarget, sameUpdateTarget } from './retained-update-target'
import {
  DEFAULT_BROWSER_PAGE_ZOOM_LEVEL,
  normalizeBrowserPageZoomLevel
} from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { normalizeKagiSessionLink } from '../../../../../shared/browser/navigation/browser-url'
import { DEFAULT_BROWSER_DEVTOOLS_DOCK_LAYOUT } from '../../../../../shared/browser/devtools/browser-devtools-dock'
import {
  DEFAULT_BROWSER_EXTENSION_SIDE_PANEL_WIDTH,
  normalizeBrowserExtensionSidePanelWidth
} from '../../../../../shared/browser/extensions/browser-extension-side-panel-types'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { AppStoreGet, AppStoreSet } from '../../types'

function createUpdateRetryActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    updateInstallFailure: null,
    updateInstallPending: null,
    requestUpdateInstall: (downloadedVersion) => {
      if (get().updateInstallPending) {
        return
      }
      const target = get().retainedUpdateTarget
      set({ updateInstallFailure: null, updateInstallPending: { downloadedVersion } })
      void requestUpdateRestart()
        .catch((error: unknown) => {
          if (target && get().retainedUpdateTarget === target) {
            set({ updateInstallFailure: { message: readIpcErrorDetail(error) ?? String(error) } })
          }
        })
        .finally(() => {
          set({ updateInstallPending: null })
        })
    },
    updateRetryVersion: null,
    retryUpdateDownload: (version) => {
      const { updateStatus, updateRetryVersion } = get()
      if (
        updateRetryVersion ||
        updateStatus.state !== 'error' ||
        updateStatus.version !== version
      ) {
        return
      }
      set({ updateRetryVersion: version, updateSettingsRun: null })
      void window.api.updater
        .download()
        .catch(console.error)
        .finally(() => {
          // Main didn't take it, so Retry must work again.
          if (get().updateStatus === updateStatus) {
            set({ updateRetryVersion: null })
          }
        })
    },
    endUpdateRetry: () => set({ updateRetryVersion: null })
  }
}

export function createUiUpdateActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    updateStatus: { state: 'idle' },
    retainedUpdateTarget: null,
    setUpdateStatus: (status) => {
      const {
        updateStatus: previousStatus,
        updateRetryVersion,
        retainedUpdateTarget,
        updateUserInitiatedCycle,
        updateSettingsRun
      } = get()
      const update: Partial<
        Pick<
          UISlice,
          | 'updateStatus'
          | 'retainedUpdateTarget'
          | 'updateInstallFailure'
          | 'updateRetryVersion'
          | 'updateChangelog'
          | 'updateCardCollapsed'
          | 'updateCardClosedByUser'
          | 'updateUserInitiatedCycle'
          | 'updateSettingsRun'
        >
      > = {
        updateStatus: status,
        retainedUpdateTarget: reconcileRetainedUpdateTarget(retainedUpdateTarget, status)
      }
      const installing = status.state === 'downloaded' && status.installing === true
      if (update.retainedUpdateTarget !== retainedUpdateTarget || installing) {
        update.updateInstallFailure = null
      }
      // A retry may look for a newer release first.
      if (
        status.state !== 'checking' &&
        (status.state !== 'downloading' || status.version !== updateRetryVersion)
      ) {
        update.updateRetryVersion = null
      }
      if (status.state === 'checking') {
        update.updateUserInitiatedCycle = status.userInitiated === true
      } else if (status.state === 'idle') {
        update.updateUserInitiatedCycle = false
      }
      const startsRun =
        (status.state === 'checking' && previousStatus.state !== 'checking') ||
        (status.state === 'downloading' &&
          !status.automaticDownload &&
          previousStatus.state !== 'downloading') ||
        (installing && !(previousStatus.state === 'downloaded' && previousStatus.installing))
      // The first status after a Settings action belongs to it; a later run start came from elsewhere.
      if (updateSettingsRun === 'requested') {
        update.updateSettingsRun = 'running'
      } else if (startsRun) {
        update.updateSettingsRun = null
      }
      if (status.state === 'available') {
        // Why: always overwrite (even with null) so a prior version's changelog can't leak into a later simple-mode update.
        update.updateChangelog = status.changelog ?? null
      } else if (
        status.state === 'idle' ||
        status.state === 'checking' ||
        status.state === 'not-available'
      ) {
        // Why: reset on cycle-boundary states so stale rich content from a previous cycle can't resurface.
        update.updateChangelog = null
      }
      // 'downloading'/'downloaded'/'error': leave updateChangelog untouched to keep the original 'available' content.
      const errorBecameActionable =
        status.state === 'error' &&
        previousStatus.state === 'error' &&
        ((status.userInitiated === true && !previousStatus.userInitiated) ||
          (status.recovery?.kind === 'linux-package-install' &&
            previousStatus.recovery?.kind !== 'linux-package-install'))
      const installStateChanged =
        status.state === 'downloaded' &&
        previousStatus.state === 'downloaded' &&
        Boolean(status.installing) !== Boolean(previousStatus.installing)
      const targetChanged = !sameUpdateTarget(status, previousStatus)
      if (
        status.state !== previousStatus.state ||
        targetChanged ||
        errorBecameActionable ||
        installStateChanged
      ) {
        update.updateCardClosedByUser = false
        // Quiet check failures start collapsed so the status bar can still disclose them.
        update.updateCardCollapsed =
          (status.automaticDownload === true &&
            (status.state === 'downloading' ||
              (status.state === 'error' && status.retryAction !== 'install'))) ||
          (status.state === 'error' &&
            !status.userInitiated &&
            !updateUserInitiatedCycle &&
            status.version === undefined &&
            status.recovery?.kind !== 'linux-package-install' &&
            !('version' in previousStatus && previousStatus.version !== undefined))
      }
      set(update)
    },
    ...createUpdateRetryActions(set, get),
    updateChangelog: null,
    updateUserInitiatedCycle: false,
    updateSettingsRun: null,
    setUpdateStartedInSettings: (startedInSettings) =>
      set({ updateSettingsRun: startedInSettings ? 'requested' : null }),
    dismissedUpdateVersion: null,
    dismissedUnexpectedSignoutVersion: null,
    unexpectedSignoutDismissedVersions: [],
    dismissUnexpectedSignoutCard: (version) => {
      if (get().unexpectedSignoutDismissedVersions.includes(version)) {
        return
      }
      set({
        dismissedUnexpectedSignoutVersion: version,
        unexpectedSignoutDismissedVersions: [...get().unexpectedSignoutDismissedVersions, version]
      })
      void window.api.ui.set({ dismissedUnexpectedSignoutVersion: version }).catch(console.error)
    },
    clearDismissedUpdateVersion: () => {
      set({ dismissedUpdateVersion: null })
    },
    releaseChannelOverride: null,
    setReleaseChannelOverride: (channel) => {
      void window.api.ui.set({ releaseChannelOverride: channel }).catch(console.error)
      set({ releaseChannelOverride: channel })
    },
    dismissUpdate: (versionOverride?: string) =>
      set((s) => {
        // Why: the 'error' variant has no version field, so the card passes it via versionOverride.
        const dismissedUpdateVersion =
          versionOverride ?? ('version' in s.updateStatus ? (s.updateStatus.version ?? null) : null)
        const activeNudgeId =
          'activeNudgeId' in s.updateStatus ? (s.updateStatus.activeNudgeId ?? null) : null
        // Why: persist dismissal so relaunch doesn't immediately re-show the same card until a newer release.
        void window.api.ui.set({ dismissedUpdateVersion }).catch(console.error)
        // Why: main can't otherwise tell an offered update was abandoned, which keeps a local-build session pinned and stalls background checks.
        void window.api.updater.dismissAvailableUpdate().catch(console.error)
        // Why: only consume the nudge campaign for cards from a nudge cycle, not ordinary dismissals.
        if (activeNudgeId) {
          void window.api.updater.dismissNudge().catch(console.error)
        }
        return { dismissedUpdateVersion, updateUserInitiatedCycle: false }
      }),
    updateCardClosedByUser: false,
    updateCardOpenRequest: 0,
    updateCardCollapsed: false,
    setUpdateCardCollapsed: (collapsed) =>
      set({
        updateCardClosedByUser: collapsed,
        updateCardCollapsed: collapsed,
        // Bringing a closed offer back lasts for this session; the saved dismissal stays.
        ...(collapsed
          ? {}
          : {
              dismissedUpdateVersion: null,
              updateCardOpenRequest: get().updateCardOpenRequest + 1
            })
      }),
    updateReassuranceSeen: false,
    markUpdateReassuranceSeen: () => {
      void window.api.ui.set({ updateReassuranceSeen: true }).catch(console.error)
      set({ updateReassuranceSeen: true })
    },
    seenMacosUpdateRequirement: null,
    markMacosUpdateRequirementSeen: (minimumMacosVersion) => {
      void window.api.ui
        .set({ seenMacosUpdateRequirement: minimumMacosVersion })
        .catch(console.error)
      set({ seenMacosUpdateRequirement: minimumMacosVersion })
    },
    osc52ClipboardDefaultOnNoticePending: false,
    clearOsc52ClipboardDefaultOnNotice: () => {
      // Clear locally before persisting to prevent repeat toasts on failure; next launch may re-arm the notice.
      set({ osc52ClipboardDefaultOnNoticePending: false })
      void window.api.ui.set({ osc52ClipboardDefaultOnNoticePending: false }).catch(console.error)
    },
    isFullScreen: false,
    setIsFullScreen: (v) => set({ isFullScreen: v }),
    browserDefaultUrl: null,
    setBrowserDefaultUrl: (url) => {
      void window.api.ui.set({ browserDefaultUrl: url }).catch(console.error)
      set({ browserDefaultUrl: url })
    },
    browserDefaultSearchEngine: null,
    setBrowserDefaultSearchEngine: (engine) => {
      void window.api.ui.set({ browserDefaultSearchEngine: engine }).catch(console.error)
      set({ browserDefaultSearchEngine: engine })
    },
    browserDefaultZoomLevel: DEFAULT_BROWSER_PAGE_ZOOM_LEVEL,
    setBrowserDefaultZoomLevel: (level) => {
      const normalized = normalizeBrowserPageZoomLevel(level)
      void window.api.ui.set({ browserDefaultZoomLevel: normalized }).catch(console.error)
      set({ browserDefaultZoomLevel: normalized })
    },
    browserKagiSessionLink: null,
    setBrowserKagiSessionLink: (link) => {
      const normalized = link ? normalizeKagiSessionLink(link) : null
      void window.api.ui.set({ browserKagiSessionLink: normalized }).catch(console.error)
      set({ browserKagiSessionLink: normalized })
    },
    browserDevToolsDock: DEFAULT_BROWSER_DEVTOOLS_DOCK_LAYOUT,
    setBrowserDevToolsDock: (layout) => {
      void window.api.ui.set({ browserDevToolsDock: layout }).catch(console.error)
      set({ browserDevToolsDock: layout })
    },
    browserExtensionSidePanelWidth: DEFAULT_BROWSER_EXTENSION_SIDE_PANEL_WIDTH,
    setBrowserExtensionSidePanelWidth: (width) => {
      const normalized = normalizeBrowserExtensionSidePanelWidth(width)
      void window.api.ui.set({ browserExtensionSidePanelWidth: normalized }).catch(console.error)
      set({ browserExtensionSidePanelWidth: normalized })
    }
  }
}
