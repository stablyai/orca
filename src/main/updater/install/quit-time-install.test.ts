import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'

const { loadedUpdater, markerDirRef } = vi.hoisted(() => ({
  loadedUpdater: { autoInstallOnAppQuit: false },
  markerDirRef: { dir: '' }
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.5.0' }
}))
vi.mock('../mac-install/updater-mac-install', () => ({
  isMacInstallerReady: () => false
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => markerDirRef.dir || tmpdir()
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => loadedUpdater
}))

import { createUpdaterCollaborators } from '../updater-collaborators'
import { isWindowsProtectedInstallDirectory, QuitTimeInstall } from './quit-time-install'
import { setUpdaterOutcomeSink } from '../lifecycle/updater-state'

const WINDOWS_ENV: NodeJS.ProcessEnv = {
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramW6432: 'D:\\Program Files64'
}

const tempDirs: string[] = []

afterEach(() => {
  setUpdaterOutcomeSink(null)
  loadedUpdater.autoInstallOnAppQuit = false
  markerDirRef.dir = ''
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeQuitTimeInstall(execPath: string, env: NodeJS.ProcessEnv = WINDOWS_ENV) {
  const updater = createUpdaterCollaborators()
  updater.feed.autoUpdater()
  const quitTimeInstall = new QuitTimeInstall({
    settings: updater.settings,
    feed: updater.feed,
    status: updater.status,
    teamRules: updater.teamRules,
    platform: 'win32',
    execPath,
    env
  })
  return { quitTimeInstall }
}

describe('QuitTimeInstall Windows protected-directory gate', () => {
  it('synchronously disables autoInstallOnAppQuit under Program Files and Program Files (x86) while keeping background downloads supported', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))

    for (const protectedExec of [
      'C:\\Program Files\\Orca\\Orca.exe',
      'c:/program files (x86)/Orca/Orca.exe',
      'D:\\Program Files64\\Orca\\Orca.exe'
    ]) {
      loadedUpdater.autoInstallOnAppQuit = true
      const { quitTimeInstall } = makeQuitTimeInstall(protectedExec)
      quitTimeInstall.setSupported(true)

      expect(quitTimeInstall.isSupported).toBe(true)
      expect(quitTimeInstall.isInstallDirWritable).toBe(false)

      quitTimeInstall.applyToOffer(false)
      expect(loadedUpdater.autoInstallOnAppQuit).toBe(false)

      quitTimeInstall.applyTeamPolicy()
      expect(loadedUpdater.autoInstallOnAppQuit).toBe(false)

      quitTimeInstall.acceptsDownload('1.6.0', false)
      await quitTimeInstall.recordInstallOnQuit()
    }

    expect(outcomes).toEqual([
      { stage: 'install', trigger: 'quit', result: 'deferred', reason: 'install_dir_unwritable' },
      { stage: 'install', trigger: 'quit', result: 'deferred', reason: 'install_dir_unwritable' },
      { stage: 'install', trigger: 'quit', result: 'deferred', reason: 'install_dir_unwritable' }
    ])
  })

  it('synchronously enables autoInstallOnAppQuit for per-user LocalAppData installs and records handoff on quit', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const markerDir = mkdtempSync(join(tmpdir(), 'orca-quit-marker-'))
    tempDirs.push(markerDir)
    markerDirRef.dir = markerDir

    // Non-matching prefix sibling must not be misclassified as Program Files.
    expect(
      isWindowsProtectedInstallDirectory('C:\\Program Files Custom\\Orca\\Orca.exe', WINDOWS_ENV)
    ).toBe(false)
    // Partial environment still catches canonical Program Files (x86) default.
    expect(
      isWindowsProtectedInstallDirectory('C:\\Program Files (x86)\\Orca\\Orca.exe', {
        ProgramFiles: 'C:\\Program Files'
      })
    ).toBe(true)

    const { quitTimeInstall } = makeQuitTimeInstall(
      'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe'
    )
    quitTimeInstall.setSupported(true)
    expect(quitTimeInstall.isInstallDirWritable).toBe(true)

    quitTimeInstall.applyToOffer(false)
    expect(loadedUpdater.autoInstallOnAppQuit).toBe(true)

    quitTimeInstall.acceptsDownload('1.6.0', false)
    await quitTimeInstall.recordInstallOnQuit()

    expect(outcomes).toEqual([
      { stage: 'install', trigger: 'quit', result: 'handoff', reason: 'none' }
    ])
  })
})
