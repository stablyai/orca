import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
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

type ProfileIdentity = { dev: bigint; ino: bigint; birthtimeNs: bigint }

export type InstalledImportRun = {
  destination: string
  host?: string
  family: string
  profile?: string
  browser?: DetectedBrowser
  identity?: ProfileIdentity
  waitForNextStep: () => void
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
      retainImportSelection(owner, [key], () => paused.delete(runId))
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

// Another Linux installation can become the most recently used while approval is open.
export async function checkImportProfile(
  run: InstalledImportRun,
  browser: DetectedBrowser
): Promise<BrowserCookieImportFailure | undefined> {
  const directory = browser.rootPath
    ? join(browser.rootPath, browser.selectedProfile)
    : browser.profileFolders?.get(browser.selectedProfile)
  if (directory) {
    let info: BigIntStats
    try {
      info = await stat(directory, { bigint: true })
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
    if (!info.isDirectory()) {
      return expiredImportSource()
    }
    const { dev, ino, birthtimeNs } = info
    const saved = run.identity
    if (
      saved &&
      (saved.dev !== dev || saved.ino !== ino || (!ino && saved.birthtimeNs !== birthtimeNs))
    ) {
      return expiredImportSource()
    }
    run.identity ??= { dev, ino, birthtimeNs }
  } else if (browser.family !== 'safari') {
    return expiredImportSource()
  }
  run.browser = browser
  return undefined
}
