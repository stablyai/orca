import type { DetectedBrowser } from '../cookies/sources/browser-cookie-source-profiles'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import { isTeamBrowserExtensionsBlocked } from '../browser-team-policy'
import { setBrowserExtensionEnabled } from '../extensions/browser-extension-management'
import { getBrowserExtensionInstallStore } from '../extensions/installation/browser-extension-install-store'
import { notifyBrowserExtensionListChanged } from '../extensions/installation/browser-extension-list-changes'
import {
  discardStagedWebStoreExtension,
  type StagedWebStoreExtension
} from '../extensions/installation/browser-extension-webstore-install'
import { isBrowserExtensionEnabledInProfile } from '../extensions/web-store/browser-extension-webstore-service'
import {
  classifyChromiumProfileExtensions,
  findSourceProfileDirectory,
  readExtensionSettingsMap,
  type DiscoveredChromiumExtension
} from './browser-extensions-discovery'
import { translateMain as t } from '../../i18n/main-i18n'
import {
  downloadAndStage,
  extensionImportCanceledReason,
  installWithApproval,
  type BrowserExtensionImportSkippedItem,
  type DownloadItem,
  type ExtensionsImportOptions,
  type ImportProgress
} from './browser-extensions-staged-install'

export type BrowserExtensionsImportCategoryResult = {
  status: 'success' | 'warning' | 'error'
  installedCount: number
  alreadyInstalledCount: number
  installedNames: string[]
  skippedItems: BrowserExtensionImportSkippedItem[]
  error?: string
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

export async function importBrowserExtensionsFromProfile(
  browser:
    | DetectedBrowser
    | { family: 'folder'; label: string; extensions: DiscoveredChromiumExtension[] },
  profileId: string,
  options: ExtensionsImportOptions
): Promise<BrowserExtensionsImportCategoryResult> {
  if (!isBrowserExtensionSupportEnabled() || isTeamBrowserExtensionsBlocked()) {
    return emptyExtensionError(
      t('browser.import.extensions.turnedOff', 'Browser extensions are turned off in Settings.')
    )
  }
  const selected = options.extensionIds ? new Set(options.extensionIds) : null
  let discovered: DiscoveredChromiumExtension[]
  if (browser.family === 'folder') {
    discovered = selected
      ? browser.extensions.filter((item) => selected.has(item.id))
      : browser.extensions
  } else {
    const profileDir = await findSourceProfileDirectory(browser)
    if (!profileDir) {
      return emptyExtensionError(
        t(
          'browser.import.extensions.cantImportFromBrowser',
          "Extensions can't be imported from {{browser}}.",
          { browser: browser.label }
        )
      )
    }
    options.signal?.throwIfAborted()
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
    const entries = selected
      ? Object.fromEntries(Object.entries(settings).filter(([id]) => selected.has(id)))
      : settings
    discovered = await classifyChromiumProfileExtensions(
      entries,
      profileDir,
      'import',
      options.signal
    )
  }

  options.signal?.throwIfAborted()
  if (selected && discovered.length !== selected.size) {
    return emptyExtensionError(
      t(
        'browser.import.extensions.couldNotReadList',
        "Could not read {{browser}}'s extension list.",
        { browser: browser.label }
      )
    )
  }
  const progress: ImportProgress = {
    installedNames: [],
    alreadyInstalledCount: 0,
    skippedItems: [],
    promptDeclined: false,
    anyItemFailed: false
  }
  const toDownload = await enableKnownExtensions(
    discovered,
    profileId,
    options,
    progress,
    browser.family !== 'folder' && !options.runId
  )
  const uncommitted = new Set<StagedWebStoreExtension>()
  try {
    const stagedItems = await downloadAndStage(toDownload, options, progress, uncommitted)
    if (stagedItems.length > 0) {
      await options.waitBeforePrompt
      await installWithApproval(stagedItems, profileId, options, progress, uncommitted)
    }
  } finally {
    await Promise.allSettled(
      [...uncommitted].map((staged) => discardStagedWebStoreExtension(staged))
    )
    if (progress.installedNames.length > 0) {
      notifyBrowserExtensionListChanged()
    }
  }
  return summarizeImport(browser, progress, toDownload.length > 0)
}

/** Turns on extensions Orca already has, and returns the ones it must download. */
async function enableKnownExtensions(
  discovered: readonly DiscoveredChromiumExtension[],
  profileId: string,
  { signal }: ExtensionsImportOptions,
  progress: ImportProgress,
  allowReenable: boolean
): Promise<DownloadItem[]> {
  const toDownload: DownloadItem[] = []
  for (const item of discovered) {
    if (item.kind === 'skipped') {
      progress.skippedItems.push({ id: item.id, name: item.name, reason: item.reason })
      continue
    }
    if (isBrowserExtensionEnabledInProfile(profileId, item.id)) {
      progress.alreadyInstalledCount += 1
      continue
    }
    const existing = getBrowserExtensionInstallStore().get(item.id)
    if (!existing) {
      toDownload.push({ id: item.id, name: item.name })
      continue
    }
    const name = existing.name || item.name
    if (!allowReenable) {
      progress.skippedItems.push({
        id: item.id,
        name,
        reason: t(
          'browser.import.extensions.alreadyDisabled',
          'Already installed. Enable it in Extensions.'
        )
      })
      continue
    }
    if (signal?.aborted) {
      progress.skippedItems.push({ id: item.id, name, reason: extensionImportCanceledReason() })
      continue
    }
    const enabled = await setBrowserExtensionEnabled(profileId, item.id, true)
    if (enabled.ok) {
      progress.installedNames.push(name)
    } else {
      progress.anyItemFailed = true
      progress.skippedItems.push({ id: item.id, name, reason: enabled.error })
    }
  }
  return toDownload
}

function summarizeImport(
  browser: { label: string },
  progress: ImportProgress,
  triedDownloads: boolean
): BrowserExtensionsImportCategoryResult {
  const { installedNames, alreadyInstalledCount, skippedItems } = progress
  const result = {
    installedCount: installedNames.length,
    alreadyInstalledCount,
    installedNames,
    skippedItems
  }
  if (skippedItems.length === 0) {
    return { status: 'success', ...result }
  }
  const isOnlyPartial =
    installedNames.length + alreadyInstalledCount > 0 ||
    !triedDownloads ||
    (progress.promptDeclined && !progress.anyItemFailed)
  if (isOnlyPartial) {
    return { status: 'warning', ...result }
  }
  return {
    status: 'error',
    ...result,
    error: t(
      'browser.import.extensions.importFailed',
      "Extensions couldn't be imported from {{browser}}.",
      { browser: browser.label }
    )
  }
}
