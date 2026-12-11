import { join } from 'node:path'
import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import { setBrowserExtensionEnabled } from '../extensions/browser-extension-management'
import { getBrowserExtensionInstallStore } from '../extensions/installation/browser-extension-install-store'
import { notifyBrowserExtensionListChanged } from '../extensions/installation/browser-extension-list-changes'
import { readBrowserExtensionIconDataUrl } from '../extensions/installation/browser-extension-manifest'
import { withBrowserExtensionLock } from '../extensions/installation/browser-extension-mutation-lock'
import {
  commitStagedWebStoreExtension,
  discardStagedWebStoreExtension,
  stageWebStoreExtension,
  type StagedWebStoreExtension
} from '../extensions/installation/browser-extension-webstore-install'
import {
  requestBrowserExtensionInstallOutcome,
  type BrowserExtensionInstallPromptOutcome
} from '../extensions/permissions/browser-extension-install-prompt'
import { downloadWebStoreCrx } from '../extensions/web-store/browser-extension-webstore-download'
import { notifyChromeWebStoreInstalled } from '../extensions/web-store/browser-extension-webstore-events'
import { isBrowserExtensionEnabledInProfile } from '../extensions/web-store/browser-extension-webstore-service'
import {
  classifyChromiumProfileExtensions,
  readExtensionSettingsMap
} from './browser-extensions-discovery'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { mainI18n, translateMain as t } from '../../i18n/main-i18n'

const EXTENSION_DOWNLOAD_CONCURRENCY = 3

export type BrowserExtensionImportSkippedItem = {
  id: string
  name: string
  reason: string
}

export type BrowserExtensionsImportCategoryResult = {
  status: 'success' | 'warning' | 'error'
  installedCount: number
  alreadyInstalledCount: number
  installedNames: string[]
  skippedItems: BrowserExtensionImportSkippedItem[]
  error?: string
}

type StagedImportItem = {
  id: string
  name: string
  staged: StagedWebStoreExtension
}

function emptyExtensionError(error: string): BrowserExtensionsImportCategoryResult {
  return {
    status: 'error',
    installedCount: 0,
    alreadyInstalledCount: 0,
    installedNames: [],
    skippedItems: [],
    error
  }
}

function summarizeInstallError(error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : String(error)
  return message.length > 140 ? `${sliceAtCodeUnitLimit(message, 137)}…` : message
}

export function formatBatchPromptName(names: readonly string[], lang = mainI18n.language): string {
  let locale = 'en'
  try {
    locale = (lang && Intl.ListFormat.supportedLocalesOf([lang])[0]) || 'en'
  } catch {
    // Unsupported or pseudo locale tags fall back to English.
  }
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names)
}

const extensionImportCanceledReason = (): string =>
  t('browser.import.extensions.importCanceled', 'Import was canceled')

async function promptForStagedExtensions(
  renderer: Electron.WebContents,
  profileId: string,
  stagedItems: readonly StagedImportItem[],
  signal?: AbortSignal
): Promise<BrowserExtensionInstallPromptOutcome> {
  const profileLabel = browserSessionRegistry.getProfile(profileId)?.label ?? null
  const permissions = [...new Set(stagedItems.flatMap((item) => item.staged.access.permissions))]
  const hostPermissions = [
    ...new Set(stagedItems.flatMap((item) => item.staged.access.hostPermissions))
  ]
  const isSingle = stagedItems.length === 1
  const iconDataUrl = isSingle
    ? await readBrowserExtensionIconDataUrl(
        stagedItems[0].staged.directory,
        stagedItems[0].staged.summary.iconPath
      )
    : null
  return requestBrowserExtensionInstallOutcome(
    renderer,
    {
      kind: 'install',
      name: isSingle
        ? stagedItems[0].staged.summary.name
        : formatBatchPromptName(stagedItems.map((item) => item.staged.summary.name)),
      iconDataUrl,
      permissions,
      hostPermissions,
      profileLabel
    },
    undefined,
    signal
  )
}

export async function importBrowserExtensionsFromProfile(
  browser: DetectedBrowser,
  profileId: string,
  options: {
    renderer: Electron.WebContents
    signal?: AbortSignal
    waitBeforePrompt?: Promise<void>
  }
): Promise<BrowserExtensionsImportCategoryResult> {
  if (!isBrowserExtensionSupportEnabled()) {
    return emptyExtensionError(
      t('browser.import.extensions.turnedOff', 'Browser extensions are turned off in Settings.')
    )
  }

  const def = CHROMIUM_BROWSERS.find((entry) => entry.family === browser.family)
  const root = def ? (browser.rootPath ?? (await browserRootPath(def))) : null
  if (!def || !root || !isSafeBrowserProfileDirectory(browser.selectedProfile)) {
    return emptyExtensionError(
      t(
        'browser.import.extensions.cantImportFromBrowser',
        "Extensions can't be imported from {{browser}}.",
        { browser: browser.label }
      )
    )
  }

  const profileDir = join(root, browser.selectedProfile)
  const settings = await readExtensionSettingsMap(profileDir)
  if (!settings) {
    return emptyExtensionError(
      t(
        'browser.import.extensions.couldNotReadList',
        "Could not read {{browser}}'s extension list.",
        { browser: browser.label }
      )
    )
  }

  const classified = await classifyChromiumProfileExtensions(settings, profileDir)
  const skippedItems: BrowserExtensionImportSkippedItem[] = []
  const toDownload: { id: string; name: string }[] = []
  const installedNames: string[] = []
  let installedCount = 0
  let alreadyInstalledCount = 0
  let listChanged = false
  // Declining the prompt is the user's choice, not a failure, but it must not hide real failures.
  let promptDeclined = false
  let anyItemFailed = false

  for (const item of classified) {
    if (item.kind === 'skipped') {
      skippedItems.push({ id: item.id, name: item.name, reason: item.reason })
      continue
    }
    if (isBrowserExtensionEnabledInProfile(profileId, item.id)) {
      alreadyInstalledCount += 1
      continue
    }
    const existing = getBrowserExtensionInstallStore().get(item.id)
    if (existing) {
      if (options.signal?.aborted) {
        skippedItems.push({
          id: item.id,
          name: existing.name || item.name,
          reason: extensionImportCanceledReason()
        })
        continue
      }
      const enabled = await setBrowserExtensionEnabled(profileId, item.id, true)
      if (enabled.ok) {
        installedCount += 1
        installedNames.push(existing.name || item.name)
        listChanged = true
      } else {
        anyItemFailed = true
        skippedItems.push({ id: item.id, name: existing.name || item.name, reason: enabled.error })
      }
      continue
    }
    toDownload.push({ id: item.id, name: item.name })
  }

  const stagedItems: StagedImportItem[] = []
  const uncommitted = new Set<StagedWebStoreExtension>()
  let stageTail = Promise.resolve()

  try {
    await forEachWithConcurrency(
      toDownload,
      EXTENSION_DOWNLOAD_CONCURRENCY,
      async ({ id, name }) => {
        if (options.signal?.aborted) {
          skippedItems.push({ id, name, reason: extensionImportCanceledReason() })
          return
        }
        try {
          // Serialize disk unpacking while overlapping network downloads, dropping CRX buffers right after staging.
          const crx = await downloadWebStoreCrx(id, { signal: options.signal })
          let staged: StagedWebStoreExtension | null = null
          const task = stageTail.then(async () => {
            staged = await stageWebStoreExtension(crx)
          })
          stageTail = task.catch(() => undefined)
          await task
          if (staged) {
            uncommitted.add(staged)
            stagedItems.push({ id, name, staged })
          }
        } catch (error) {
          anyItemFailed = true
          skippedItems.push({ id, name, reason: summarizeInstallError(error) })
        }
      }
    )

    if (stagedItems.length > 0) {
      if (options.waitBeforePrompt) {
        await options.waitBeforePrompt
      }
      const outcome = await promptForStagedExtensions(
        options.renderer,
        profileId,
        stagedItems,
        options.signal
      )
      if (outcome !== 'accepted') {
        promptDeclined = outcome === 'declined'
        for (const item of stagedItems) {
          skippedItems.push({
            id: item.id,
            name: item.staged.summary.name || item.name,
            reason: t('browser.import.extensions.installCanceled', 'Installation was canceled')
          })
        }
      } else {
        for (const item of stagedItems) {
          if (options.signal?.aborted) {
            skippedItems.push({
              id: item.id,
              name: item.staged.summary.name || item.name,
              reason: extensionImportCanceledReason()
            })
            continue
          }
          try {
            const installed = await withBrowserExtensionLock(item.id, () => {
              // commitStagedWebStoreExtension owns discarding staged on failure once entered under the lock.
              uncommitted.delete(item.staged)
              return commitStagedWebStoreExtension(item.staged, profileId, {
                notifyListChanged: false
              })
            })
            notifyChromeWebStoreInstalled(installed)
            installedCount += 1
            installedNames.push(installed.name || item.name)
            listChanged = true
          } catch (error) {
            skippedItems.push({
              id: item.id,
              name: item.name,
              reason: summarizeInstallError(error)
            })
          }
        }
      }
    }
  } finally {
    await Promise.allSettled(
      [...uncommitted].map((staged) => discardStagedWebStoreExtension(staged))
    )
    if (listChanged) {
      notifyBrowserExtensionListChanged()
    }
  }

  const totalHandled = installedCount + alreadyInstalledCount
  const status =
    skippedItems.length === 0
      ? 'success'
      : totalHandled > 0 || toDownload.length === 0 || (promptDeclined && !anyItemFailed)
        ? 'warning'
        : 'error'

  return {
    status,
    installedCount,
    alreadyInstalledCount,
    installedNames,
    skippedItems,
    ...(status === 'error'
      ? {
          error: t(
            'browser.import.extensions.importFailed',
            "Extensions couldn't be imported from {{browser}}.",
            { browser: browser.label }
          )
        }
      : {})
  }
}
