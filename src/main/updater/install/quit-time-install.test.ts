import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'

const { loadedUpdater } = vi.hoisted(() => ({
  loadedUpdater: { autoInstallOnAppQuit: false }
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.5.0' }
}))
vi.mock('../mac-install/updater-mac-install', () => ({
  isMacInstallerReady: () => false
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => tmpdir()
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => loadedUpdater
}))

import { createUpdaterCollaborators } from '../updater-collaborators'
import { QuitTimeInstall } from './quit-time-install'
import { setUpdaterOutcomeSink } from '../lifecycle/updater-state'

const tempDirs: string[] = []

afterEach(() => {
  setUpdaterOutcomeSink(null)
  loadedUpdater.autoInstallOnAppQuit = false
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeQuitTimeInstall(execPath: string) {
  const updater = createUpdaterCollaborators()
  updater.feed.autoUpdater()
  const quitTimeInstall = new QuitTimeInstall({
    settings: updater.settings,
    feed: updater.feed,
    status: updater.status,
    teamRules: updater.teamRules,
    platform: 'win32',
    execPath
  })
  return { quitTimeInstall }
}

describe('QuitTimeInstall Windows writability gate', () => {
  it('disables autoInstallOnAppQuit when Windows install dir is unwritable while keeping background downloads supported', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const missingInstallDir = join(
      tmpdir(),
      `orca-unwritable-${Date.now()}-${Math.random()}`,
      'Orca.exe'
    )
    const { quitTimeInstall } = makeQuitTimeInstall(missingInstallDir)

    quitTimeInstall.setSupported(true)
    expect(await quitTimeInstall.refreshInstallDirWritable()).toBe(false)
    expect(quitTimeInstall.isSupported).toBe(true)

    quitTimeInstall.applyToOffer(false)
    expect(loadedUpdater.autoInstallOnAppQuit).toBe(false)

    quitTimeInstall.applyTeamPolicy()
    expect(loadedUpdater.autoInstallOnAppQuit).toBe(false)

    quitTimeInstall.acceptsDownload('1.6.0', false)
    await quitTimeInstall.recordInstallOnQuit()
    expect(outcomes).toContainEqual({
      stage: 'install',
      trigger: 'quit',
      result: 'deferred',
      reason: 'install_dir_unwritable'
    })
  })

  it('enables autoInstallOnAppQuit when Windows install dir is writable', async () => {
    const writableDir = mkdtempSync(join(tmpdir(), 'orca-writable-install-'))
    tempDirs.push(writableDir)
    const { quitTimeInstall } = makeQuitTimeInstall(join(writableDir, 'Orca.exe'))

    quitTimeInstall.setSupported(true)
    expect(await quitTimeInstall.refreshInstallDirWritable()).toBe(true)

    quitTimeInstall.applyToOffer(false)
    expect(loadedUpdater.autoInstallOnAppQuit).toBe(true)
  })
})
