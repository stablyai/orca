import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
const { l, d, getDir } = vi.hoisted(() => {
  const d = { v: '' }
  return { l: { autoInstallOnAppQuit: false }, d, getDir: () => d.v || tmpdir() }
})
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.5.0' } }))
vi.mock('../mac-install/updater-mac-install', () => ({ isMacInstallerReady: () => false }))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: getDir
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => l }))
import { createUpdaterCollaborators } from '../updater-collaborators'
import { setUpdaterOutcomeSink } from '../lifecycle/updater-state'
import { isWindowsProtectedInstallDirectory as isProt, QuitTimeInstall } from './quit-time-install'
const [PF, P64, O] = ['C:\\Program Files', 'D:\\Program Files64', '\\Orca\\Orca.exe']
const ENV = { ProgramFiles: PF, 'ProgramFiles(x86)': `${PF} (x86)`, ProgramW6432: P64 }
const Q = { stage: 'install', trigger: 'quit' }
const out = (result: string, reason: string) => ({ ...Q, result, reason })
const outcomes: AppUpdateOutcome[] = []
const dirs: string[] = []
afterEach(() => {
  setUpdaterOutcomeSink(null)
  l.autoInstallOnAppQuit = false
  d.v = ''
  outcomes.length = 0
  dirs.splice(0).forEach((x) => rmSync(x, { recursive: true, force: true }))
})
async function runQuit(platform: NodeJS.Platform, execPath: string, init: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-quit-marker-'))
  dirs.push((d.v = dir))
  l.autoInstallOnAppQuit = init
  setUpdaterOutcomeSink((o) => outcomes.push(o))
  const u = createUpdaterCollaborators()
  u.settings.connect({ getAutomaticUpdateMode: () => 'auto' })
  u.feed.autoUpdater()
  const q = new QuitTimeInstall({ ...u, platform, execPath, env: ENV })
  q.setSupported(true)
  q.applyToOffer(false)
  const afterOffer = l.autoInstallOnAppQuit
  q.applyTeamPolicy()
  q.acceptsDownload('1.6.0', false)
  await q.recordInstallOnQuit()
  const markerPath = getQuitInstallMarkerPath(dir)
  const marker = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : null
  return [q.isSupported, q.isInstallDirWritable, afterOffer, l.autoInstallOnAppQuit, marker]
}
it('QuitTimeInstall disables silent quit-time install and marker writes on Windows', async () => {
  for (const p of [`${PF}${O}`, 'c:/program files (x86)/Orca/Orca.exe', `${P64}${O}`]) {
    expect(await runQuit('win32', p, true)).toEqual([true, false, false, false, null])
  }
  const p = [isProt(`${PF} Custom${O}`, ENV), isProt(`${PF} (x86)${O}`, { ProgramFiles: PF })]
  expect(p).toEqual([false, true])
  const localAppData = `C:\\Users\\alice\\AppData\\Local\\Programs${O}`
  expect(await runQuit('win32', localAppData, true)).toEqual([true, true, false, false, null])
  expect(await runQuit('win32', localAppData, false)).toEqual([true, true, false, false, null])
  expect(outcomes).toEqual([])
})
it('QuitTimeInstall arms autoInstallOnAppQuit and writes the quit marker on darwin and non-root linux', async () => {
  const pid = String(process.pid)
  expect(await runQuit('darwin', '/Applications/Orca.app/Contents/MacOS/Orca', false)).toEqual([
    true,
    true,
    true,
    true,
    pid
  ])
  expect(await runQuit('linux', '/tmp/.mount_Orca/orca', false)).toEqual([
    true,
    true,
    true,
    true,
    pid
  ])
  expect(outcomes).toEqual([out('handoff', 'none'), out('handoff', 'none')])
})
