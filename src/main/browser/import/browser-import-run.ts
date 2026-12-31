import { constants } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserDataImportRequest } from '#shared/browser/import/browser-data-import-types'
import { translateMain as t } from '../../i18n/main-i18n'
import { isMacPrivacyDenial } from '../cookies/sources/browser-cookie-macos-privacy-denial'
import type { DetectedBrowser } from '../cookies/sources/browser-cookie-source-profiles'
import { releaseImportSelection, retainImportSelection } from './browser-import-selection'

export type InstalledImportRun = {
  destination: string
  host?: string
  family: string
  profile?: string
  browser?: DetectedBrowser
  directory?: FileHandle
  waitForNextStep: () => void
  close: () => Promise<void>
}

const waiting = new WeakMap<Electron.WebContents, Map<string, InstalledImportRun>>()

export function installedImportRun(
  owner: Electron.WebContents,
  request: BrowserDataImportRequest
): InstalledImportRun | undefined {
  const { runId, sourceStep, profileId, sshTargetId, browserFamily, browserProfile } = request
  if (!runId) {
    return undefined
  }
  const paused = waiting.get(owner) ?? new Map<string, InstalledImportRun>()
  const current = paused.get(runId)
  const key = `run:${runId}`
  if (sourceStep !== 'first') {
    if (
      !current ||
      current.destination !== profileId ||
      current.host !== sshTargetId ||
      (browserFamily !== 'file' &&
        (current.family !== browserFamily || current.profile !== browserProfile))
    ) {
      return undefined
    }
    // The active request owns cancellation. Only the gap between steps has an expiry.
    paused.delete(runId)
    releaseImportSelection(owner, key)
    return current
  }
  if (current) {
    return undefined
  }
  waiting.set(owner, paused)
  const run: InstalledImportRun = {
    destination: profileId,
    host: sshTargetId,
    family: browserFamily,
    profile: browserProfile,
    waitForNextStep() {
      paused.set(runId, run)
      retainImportSelection(owner, [key], () => {
        if (paused.delete(runId)) {
          void run.close()
        }
      })
    },
    async close() {
      const directory = run.directory
      run.directory = undefined
      await directory?.close().catch(() => {})
    }
  }
  return run
}

export function expiredImportSource(): BrowserCookieImportFailure {
  return {
    ok: false,
    reasonCode: 'importSourceExpired',
    reason: t('browser.import.unavailable', 'There’s no data available to import for this profile.')
  }
}

// Node omits the search-only flags from fcntl.h. Known files can be readable without a directory listing.
function directoryFlags(): number {
  if (process.platform === 'darwin') {
    return 0x40100000 // O_SEARCH
  }
  if (process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')) {
    return (1 << 21) | constants.O_DIRECTORY // O_PATH | O_DIRECTORY
  }
  return constants.O_RDONLY | (constants.O_DIRECTORY ?? 0)
}

// Keep the original directory open so its inode cannot be recycled between steps.
async function sameProfileDirectory(run: InstalledImportRun, path: string): Promise<boolean> {
  run.directory ??= await open(path, directoryFlags())
  const [held, current] = await Promise.all([
    run.directory.stat({ bigint: true }),
    stat(path, { bigint: true })
  ])
  return (
    held.isDirectory() &&
    current.isDirectory() &&
    (process.platform === 'win32' || held.nlink > 0n) &&
    held.dev === current.dev &&
    held.ino === current.ino &&
    (held.ino !== 0n || (held.birthtimeNs > 0n && held.birthtimeNs === current.birthtimeNs))
  )
}

export async function checkImportProfile(
  run: InstalledImportRun,
  browser: DetectedBrowser
): Promise<BrowserCookieImportFailure | undefined> {
  const directory = browser.rootPath
    ? join(browser.rootPath, browser.selectedProfile)
    : browser.profileFolders?.get(browser.selectedProfile)
  if (directory) {
    try {
      if (!(await sameProfileDirectory(run, directory))) {
        return expiredImportSource()
      }
    } catch (error) {
      if (isMacPrivacyDenial(error)) {
        return browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
      }
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        return expiredImportSource()
      }
      return {
        ok: false,
        reason: t('browser.import.failed', 'Couldn’t import this data. Try again.')
      }
    }
  } else if (browser.family !== 'safari') {
    return expiredImportSource()
  }
  run.browser = browser
  return undefined
}
