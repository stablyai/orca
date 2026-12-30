import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserDataImportRequest } from '#shared/browser/import/browser-data-import-types'
import type { DetectedBrowser } from '../cookies/sources/browser-cookie-source-profiles'
import { retainImportSelection } from './browser-import-selection'

type ProfileIdentity = { dev: bigint; ino: bigint; birthtimeNs: bigint }

export type InstalledImportRun = {
  destination: string
  host?: string
  family: string
  profile?: string
  browser?: DetectedBrowser
  identity?: ProfileIdentity
  release: () => void
}

const runs = new WeakMap<Electron.WebContents, Map<string, InstalledImportRun>>()

export function installedImportRun(
  owner: Electron.WebContents,
  request: BrowserDataImportRequest
): InstalledImportRun | undefined {
  const { runId, sourceStep, profileId, sshTargetId, browserFamily, browserProfile } = request
  if (!runId || !sourceStep) {
    return undefined
  }
  const active = runs.get(owner) ?? new Map<string, InstalledImportRun>()
  const current = active.get(runId)
  if (sourceStep !== 'first') {
    return current?.destination === profileId &&
      current.host === sshTargetId &&
      current.family === browserFamily &&
      current.profile === browserProfile
      ? current
      : undefined
  }
  if (current) {
    return undefined
  }
  const run: InstalledImportRun = {
    destination: profileId,
    host: sshTargetId,
    family: browserFamily,
    profile: browserProfile,
    release: retainImportSelection(owner, [`run:${runId}`], () => active.delete(runId))
  }
  active.set(runId, run)
  runs.set(owner, active)
  return run
}

// Another Linux installation can become the most recently used while approval is open.
export async function checkImportProfile(run: InstalledImportRun, browser: DetectedBrowser) {
  const directory = browser.rootPath
    ? join(browser.rootPath, browser.selectedProfile)
    : browser.profileFolders?.get(browser.selectedProfile)
  if (directory) {
    const info = await stat(directory, { bigint: true }).catch(() => null)
    if (!info?.isDirectory()) {
      return false
    }
    const { dev, ino, birthtimeNs } = info
    const saved = run.identity
    if (
      saved &&
      (saved.dev !== dev || saved.ino !== ino || (!ino && saved.birthtimeNs !== birthtimeNs))
    ) {
      return false
    }
    run.identity ??= { dev, ino, birthtimeNs }
  } else if (browser.family !== 'safari') {
    return false
  }
  run.browser = browser
  return true
}
