import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { translateMain as t } from '../../i18n/main-i18n'
import { readBrowserExtensionIconDataUrl } from '../extensions/installation/browser-extension-manifest'
import { withBrowserExtensionLock } from '../extensions/installation/browser-extension-mutation-lock'
import {
  commitStagedWebStoreExtension,
  stageWebStoreExtension,
  type StagedWebStoreExtension
} from '../extensions/installation/browser-extension-webstore-install'
import {
  requestBrowserExtensionInstallOutcome,
  type BrowserExtensionInstallPromptOutcome
} from '../extensions/permissions/browser-extension-install-prompt'
import { downloadWebStoreCrx } from '../extensions/web-store/browser-extension-webstore-download'
import { notifyChromeWebStoreInstalled } from '../extensions/web-store/browser-extension-webstore-events'
import { isTeamBrowserExtensionsBlocked } from '../browser-team-policy'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'

const EXTENSION_DOWNLOAD_CONCURRENCY = 3

export type BrowserExtensionImportSkippedItem = {
  id: string
  name: string
  reason: string
}

export type ExtensionsImportOptions = {
  renderer: Electron.WebContents
  signal?: AbortSignal
  waitBeforePrompt?: Promise<void>
  extensionIds?: string[]
  runId?: string
}

export type DownloadItem = { id: string; name: string }

export type ImportProgress = {
  installedNames: string[]
  alreadyInstalledCount: number
  skippedItems: BrowserExtensionImportSkippedItem[]
  // Declining the prompt is the user's choice, not a failure, but it must not hide real failures.
  promptDeclined: boolean
  anyItemFailed: boolean
}

type StagedImportItem = {
  id: string
  name: string
  staged: StagedWebStoreExtension
}

function summarizeInstallError(error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : String(error)
  return message.length > 140 ? `${sliceAtCodeUnitLimit(message, 137)}…` : message
}

export const extensionImportCanceledReason = (): string =>
  t('browser.import.extensions.importCanceled', 'Import was canceled')

async function promptForStagedExtensions(
  renderer: Electron.WebContents,
  profileId: string,
  stagedItems: readonly StagedImportItem[],
  runId?: string,
  signal?: AbortSignal
): Promise<BrowserExtensionInstallPromptOutcome> {
  const profileLabel = browserSessionRegistry.getProfile(profileId)?.label ?? null
  const permissions = [...new Set(stagedItems.flatMap((item) => item.staged.access.permissions))]
  const hostPermissions = [
    ...new Set(stagedItems.flatMap((item) => item.staged.access.hostPermissions))
  ]
  const extensions = await Promise.all(
    stagedItems.map(async ({ staged }) => ({
      name: staged.summary.name,
      iconDataUrl: runId
        ? null
        : await readBrowserExtensionIconDataUrl(staged.directory, staged.summary.iconPath)
    }))
  )
  const isSingle = extensions.length === 1
  return requestBrowserExtensionInstallOutcome(
    renderer,
    {
      kind: 'install',
      name: extensions.map((extension) => extension.name).join(', '),
      iconDataUrl: isSingle ? extensions[0].iconDataUrl : null,
      permissions,
      hostPermissions,
      profileLabel,
      ...(runId
        ? {
            importReview: {
              runId,
              items: stagedItems.map(({ id, staged }) => ({
                id,
                name: staged.summary.name,
                permissions: staged.access.permissions,
                hostPermissions: staged.access.hostPermissions
              }))
            }
          }
        : {}),
      ...(isSingle ? {} : { extensions })
    },
    undefined,
    signal
  )
}

/** Downloads several at once but unpacks one at a time; a failed item is skipped, not fatal. */
export async function downloadAndStage(
  toDownload: readonly DownloadItem[],
  { signal }: ExtensionsImportOptions,
  progress: ImportProgress,
  uncommitted: Set<StagedWebStoreExtension>
): Promise<StagedImportItem[]> {
  let stageTail: Promise<unknown> = Promise.resolve()
  const stagedItems = await mapWithConcurrency(
    toDownload,
    EXTENSION_DOWNLOAD_CONCURRENCY,
    async ({ id, name }) => {
      if (signal?.aborted) {
        progress.skippedItems.push({ id, name, reason: extensionImportCanceledReason() })
        return null
      }
      try {
        // Serialize disk unpacking while overlapping network downloads, dropping CRX buffers right after staging.
        const crx = await downloadWebStoreCrx(id, { signal })
        const task = stageTail.then(() => stageWebStoreExtension(crx))
        stageTail = task.catch(() => undefined)
        const staged = await task
        uncommitted.add(staged)
        return { id, name, staged }
      } catch (error) {
        progress.anyItemFailed = true
        progress.skippedItems.push({ id, name, reason: summarizeInstallError(error) })
        return null
      }
    }
  )
  return stagedItems.filter((item) => item !== null)
}

/** Asks once for every staged extension, then installs them one by one. */
export async function installWithApproval(
  stagedItems: readonly StagedImportItem[],
  profileId: string,
  { renderer, signal, runId }: ExtensionsImportOptions,
  progress: ImportProgress,
  uncommitted: Set<StagedWebStoreExtension>
): Promise<void> {
  const outcome = await promptForStagedExtensions(renderer, profileId, stagedItems, runId, signal)
  progress.promptDeclined = outcome === 'declined'
  for (const { id, name, staged } of stagedItems) {
    if (outcome !== 'accepted' || signal?.aborted) {
      progress.skippedItems.push({
        id,
        name: staged.summary.name || name,
        reason:
          outcome === 'accepted'
            ? extensionImportCanceledReason()
            : t('browser.import.extensions.installCanceled', 'Installation was canceled')
      })
      continue
    }
    try {
      const installed = await withBrowserExtensionLock(id, () => {
        if (signal?.aborted) {
          throw new Error(extensionImportCanceledReason())
        }
        if (!isBrowserExtensionSupportEnabled() || isTeamBrowserExtensionsBlocked()) {
          throw new Error(
            t(
              'browser.import.extensions.turnedOff',
              'Browser extensions are turned off in Settings.'
            )
          )
        }
        // commitStagedWebStoreExtension owns discarding staged on failure once entered under the lock.
        uncommitted.delete(staged)
        return commitStagedWebStoreExtension(staged, profileId, { notifyListChanged: false })
      })
      notifyChromeWebStoreInstalled(installed)
      progress.installedNames.push(installed.name || name)
    } catch (error) {
      progress.skippedItems.push({ id, name, reason: summarizeInstallError(error) })
    }
  }
}
