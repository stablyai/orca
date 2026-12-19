import { recordBrowserExtensionInstalled } from '../../telemetry/browser-extensions-banner'
import { startBrowserExtensionsForSettings } from './profile-sessions/browser-extension-idle-profiles'
import { isAbsolute } from 'node:path'
import type {
  BrowserExtensionActionResult,
  BrowserExtensionListResult,
  InstalledBrowserExtension
} from '../../../shared/browser/extensions/browser-extension-types'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { openBrowserExtensionOptionsPage } from './tabs-and-windows/browser-extension-options-page'
import {
  BrowserExtensionInstallListUnreadableError,
  getBrowserExtensionInstallStore
} from './installation/browser-extension-install-store'
import { reloadBrowserExtensionWhereEnabled } from './profile-sessions/browser-extension-profile-reload'
import {
  readBrowserExtensionIconDataUrl,
  readBrowserExtensionManifest
} from './installation/browser-extension-manifest'
import {
  getBrowserExtensionSessionForProfile,
  listBrowserExtensionSessions,
  loadBrowserExtensionFolderIntoProfile,
  loadBrowserExtensionIntoProfile,
  unloadBrowserExtensionEverywhere,
  unloadBrowserExtensionFromProfile,
  whenBrowserExtensionProfileLoaded
} from './profile-sessions/browser-extension-session-loader'
import { clearBrowserExtensionSessionData } from './profile-storage/browser-extension-data-removal'
import {
  forgetHeldBrowserExtensionUpdate,
  getHeldBrowserExtensionUpdate
} from './web-store/browser-extension-held-updates'
import {
  browserExtensionIdForUnpackedFolder,
  forgetPreparedBrowserExtensionDirectory
} from './installation/browser-extension-load-directory'
import {
  forgetBrowserExtensionLoadFailures,
  getBrowserExtensionLoadFailure
} from './profile-sessions/browser-extension-load-errors'
import { notifyBrowserExtensionListChanged } from './installation/browser-extension-list-changes'
import { reviewHeldBrowserExtensionUpdate } from './web-store/browser-extension-webstore-updater'
import { withBrowserExtensionLock } from './installation/browser-extension-mutation-lock'
import {
  BROWSER_EXTENSION_SUPPORT_DISABLED_ERROR,
  ensureBrowserExtensionSupportInitialized,
  isBrowserExtensionSupportEnabled
} from './browser-extension-support'
import {
  withExtensionEnabled,
  withoutExtension
} from './profile-sessions/browser-extension-profile-enablement'
import { forgetPinnedBrowserExtension } from './actions/browser-extension-toolbar-pins'
import { getBrowserExtensionProfileStateStore } from './profile-storage/browser-extension-profile-state-store'
import { getBrowserExtensionSyncStorageStore } from './profile-storage/browser-extension-sync-storage-store'
import { getBrowserExtensionDnrStore } from './declarative-net-request/session/browser-extension-dnr-store'
import { dropBrowserExtensionIdleState } from './profile-sessions/browser-extension-idle-kept-state'
import { notifyChromeWebStoreUninstalled } from './web-store/browser-extension-webstore-events'
import {
  browserExtensionSourceProfileId,
  loadBrowserExtensionWhereProfileRuns,
  unloadBrowserExtensionFromRouteProfilesOf
} from './profile-sessions/browser-extension-route-profiles'

/** Settings actions. Each returns a result instead of throwing so the renderer can show the reason. */

async function settle(action: () => Promise<void>): Promise<BrowserExtensionActionResult> {
  if (!isBrowserExtensionSupportEnabled()) {
    return {
      ok: false,
      error: BROWSER_EXTENSION_SUPPORT_DISABLED_ERROR,
      failure: { reason: 'support-disabled' }
    }
  }
  await ensureBrowserExtensionSupportInitialized()
  try {
    await action()
    return { ok: true }
  } catch (error) {
    if (error instanceof BrowserExtensionInstallListUnreadableError) {
      return { ok: false, error: error.message, failure: error.failure }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Lists host-installed extensions with enablement and load status for the requested browser profile. */
export async function listBrowserExtensionsForProfile(
  browserProfileId: string
): Promise<BrowserExtensionListResult> {
  if (!isBrowserExtensionSupportEnabled()) {
    return { active: false, extensions: [] }
  }
  const enabled = new Set(browserSessionRegistry.getEnabledExtensionIds(browserProfileId))
  const installed = getBrowserExtensionInstallStore().list()
  const extensions = await Promise.all(
    installed.map(async (extension) => ({
      id: extension.id,
      name: extension.name,
      version: extension.version,
      source: extension.source,
      path: extension.path,
      enabled: enabled.has(extension.id),
      iconDataUrl: await readBrowserExtensionIconDataUrl(extension.path, extension.iconPath),
      hasOptionsPage: extension.optionsPage !== null,
      permissions: extension.permissions,
      loadError: enabled.has(extension.id)
        ? getBrowserExtensionLoadFailure(browserProfileId, extension.id)
        : null,
      heldUpdateVersion: getHeldBrowserExtensionUpdate(extension.id)?.version ?? null
    }))
  )
  return { active: true, extensions: extensions.sort((a, b) => a.name.localeCompare(b.name)) }
}

export function setBrowserExtensionEnabled(
  callerProfileId: string,
  extensionId: string,
  enabled: boolean
): Promise<BrowserExtensionActionResult> {
  // chrome.management on an SSH or This-device page changes its local profile's list.
  const browserProfileId = browserExtensionSourceProfileId(callerProfileId)
  return settle(async () => {
    if (!browserSessionRegistry.getProfile(browserProfileId)) {
      throw new Error('Browser profile not found')
    }
    if (!enabled) {
      unloadBrowserExtensionFromProfile(browserProfileId, extensionId)
      unloadBrowserExtensionFromRouteProfilesOf(browserProfileId, extensionId)
      browserSessionRegistry.updateEnabledExtensionIds((byProfile) =>
        withExtensionEnabled(byProfile, browserProfileId, extensionId, false)
      )
      return
    }
    await withBrowserExtensionLock(extensionId, async () => {
      const installed = getBrowserExtensionInstallStore().getForWrite(extensionId)
      if (!installed) {
        throw new Error('Extension is not installed')
      }
      await startBrowserExtensionsForSettings(browserProfileId)
      await loadBrowserExtensionIntoProfile(browserProfileId, installed)
      browserSessionRegistry.updateEnabledExtensionIds((byProfile) =>
        withExtensionEnabled(byProfile, browserProfileId, extensionId, true)
      )
      // Why after saving: a Disable meanwhile cancels these loads and its save must win.
      await loadBrowserExtensionWhereProfileRuns(browserProfileId, installed)
    })
  })
}

/** Best effort per profile: leftover data must not keep the extension installed. */
async function clearBrowserExtensionDataEverywhere(extensionId: string): Promise<void> {
  await Promise.all(
    listBrowserExtensionSessions().map((sess) =>
      clearBrowserExtensionSessionData(sess, extensionId).catch((error: unknown) => {
        console.warn(`[browser-extensions] Could not clear data for ${extensionId}:`, error)
      })
    )
  )
}

/** Removes the extension from every profile (Orca installs once, enables per profile), data included. */
export function removeBrowserExtension(extensionId: string): Promise<BrowserExtensionActionResult> {
  // Why the lock: an update committing mid-removal would reinstall the extension.
  return settle(() =>
    withBrowserExtensionLock(extensionId, async () => {
      const store = getBrowserExtensionInstallStore()
      // Why first: refuse before clearing storage or unloading if installed.json cannot be read.
      store.getForWrite(extensionId)
      // Why first: chrome.storage can only be cleared through the still-loaded extension.
      await clearBrowserExtensionDataEverywhere(extensionId)
      // Why awaited: a load still in flight would write state the lines below forget.
      await unloadBrowserExtensionEverywhere(extensionId)
      browserSessionRegistry.updateEnabledExtensionIds((byProfile) =>
        withoutExtension(byProfile, extensionId)
      )
      forgetPinnedBrowserExtension(extensionId)
      getBrowserExtensionProfileStateStore().forgetExtension(extensionId)
      // Why awaited: keep the install record until the extension's saved data is deleted.
      await Promise.all([
        getBrowserExtensionSyncStorageStore().forgetExtension(extensionId),
        getBrowserExtensionDnrStore().forgetExtension(extensionId)
      ])
      forgetBrowserExtensionLoadFailures({ extensionId })
      forgetHeldBrowserExtensionUpdate(extensionId)
      dropBrowserExtensionIdleState({ extensionId })
      const removed = await store.remove(extensionId)
      if (removed) {
        forgetPreparedBrowserExtensionDirectory(removed.path)
      }
      notifyChromeWebStoreUninstalled(extensionId)
      notifyBrowserExtensionListChanged()
    })
  )
}

/** Settings › Review access for an update held because it asks for more. */
export function reviewBrowserExtensionUpdate(
  extensionId: string,
  renderer: Electron.WebContents
): Promise<BrowserExtensionActionResult> {
  return settle(() => reviewHeldBrowserExtensionUpdate(extensionId, renderer))
}

/** Settings › Reload for an unpacked extension: re-copies the folder and restarts it everywhere. */
export function reloadUnpackedBrowserExtension(
  extensionId: string
): Promise<BrowserExtensionActionResult> {
  // Why the lock: a removal finishing mid-reload would be undone by the save below.
  return settle(() =>
    withBrowserExtensionLock(extensionId, async () => {
      const store = getBrowserExtensionInstallStore()
      const installed = store.getForWrite(extensionId)
      if (installed?.source !== 'unpacked') {
        throw new Error('Only unpacked extensions can be reloaded')
      }
      const summary = await readBrowserExtensionManifest(installed.path)
      const record: InstalledBrowserExtension = {
        ...installed,
        name: summary.name,
        version: summary.version,
        iconPath: summary.iconPath,
        permissions: summary.permissions,
        hostPermissions: summary.hostPermissions,
        optionsPage: summary.optionsPage
      }
      store.save(record, true)
      await reloadBrowserExtensionWhereEnabled(record, { refresh: true })
      // Why: a CLI reload can change name, version or options page while Settings is open.
      notifyBrowserExtensionListChanged()
    })
  )
}

/** Developer "Load unpacked…": loaded from Orca's copy, enabled for the profile it was added from. */
export function addUnpackedBrowserExtension(
  browserProfileId: string,
  directory: string
): Promise<BrowserExtensionActionResult> {
  return settle(async () => {
    if (!isAbsolute(directory)) {
      throw new Error('Choose an extension folder')
    }
    const summary = await readBrowserExtensionManifest(directory)
    const extensionId = await browserExtensionIdForUnpackedFolder(directory)
    // Why the lock: a removal finishing mid-load would be undone by the save below.
    await withBrowserExtensionLock(extensionId, async () => {
      const store = getBrowserExtensionInstallStore()
      // Why before loading: a refused folder must leave no loaded copy and no rewritten profile records.
      const existing = store.getForWrite(extensionId)
      if (existing?.source === 'webstore') {
        throw new Error(`${existing.name} is already installed from the Chrome Web Store`)
      }
      const record: InstalledBrowserExtension = {
        id: extensionId,
        name: summary.name,
        version: summary.version,
        path: directory,
        source: 'unpacked',
        iconPath: summary.iconPath,
        permissions: summary.permissions,
        hostPermissions: summary.hostPermissions,
        optionsPage: summary.optionsPage
      }
      // Native load emits extension-loaded; precedence must already be durable then.
      if (!existing) {
        store.save(record)
      }
      let loaded: Electron.Extension
      try {
        await startBrowserExtensionsForSettings(browserProfileId)
        loaded = await loadBrowserExtensionFolderIntoProfile(
          browserProfileId,
          extensionId,
          directory,
          { refresh: existing === null }
        )
      } catch (error) {
        if (!existing) {
          unloadBrowserExtensionFromProfile(browserProfileId, extensionId)
          await store.remove(extensionId)
        }
        throw error
      }
      const saved = store.save({ ...record, version: loaded.version })
      browserSessionRegistry.updateEnabledExtensionIds((byProfile) =>
        withExtensionEnabled(byProfile, browserProfileId, loaded.id, true)
      )
      await loadBrowserExtensionWhereProfileRuns(browserProfileId, saved)
      if (!existing) {
        recordBrowserExtensionInstalled('unpacked')
      }
    })
    notifyBrowserExtensionListChanged()
  })
}

export function openBrowserExtensionOptions(
  browserProfileId: string,
  extensionId: string
): Promise<BrowserExtensionActionResult> {
  return settle(async () => {
    await startBrowserExtensionsForSettings(browserProfileId)
    await whenBrowserExtensionProfileLoaded(browserProfileId)
    const extension =
      getBrowserExtensionSessionForProfile(browserProfileId)?.extensions.getExtension(extensionId)
    if (!extension) {
      throw new Error('Turn the extension on to open its options')
    }
    await openBrowserExtensionOptionsPage(browserProfileId, extension, { active: true })
  })
}
