import { EventEmitter, once } from 'node:events'
import { createRequire, Module } from 'node:module'
import { afterEach, beforeEach, expect, it } from 'vitest'

const requireHere = createRequire(import.meta.url)
const electronId = createRequire(requireHere.resolve('electron-updater')).resolve('electron')

/** Squirrel.Mac as MacUpdater sees it; each test emits the native result itself. */
class FakeSquirrel extends EventEmitter {
  installs = 0
  setFeedURL(): void {}
  checkForUpdates(): void {}
  quitAndInstall(): void {
    this.installs += 1
  }
}

type MacUpdater = EventEmitter & {
  autoInstallOnAppQuit: boolean
  logger: null
  quitAndInstall: () => void
  updateDownloaded: (file: object, event: object) => Promise<unknown>
  closeServerIfExists: () => void
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

let squirrel: FakeSquirrel
let updater: MacUpdater

// vi.mock cannot reach the installed library's own require('electron'), so swap Node's cache entry while it constructs.
beforeEach(() => {
  squirrel = new FakeSquirrel()
  const previous = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: { autoUpdater: squirrel }
  })
  try {
    const library: ElectronUpdater = requireHere('electron-updater')
    updater = new library.MacUpdater(undefined, { version: '1.0.0' })
  } finally {
    if (previous) {
      requireHere.cache[electronId] = previous
    } else {
      delete requireHere.cache[electronId]
    }
  }
  updater.logger = null
})

afterEach(() => updater.closeServerIfExists())

/** Enters after the transfer, because doDownloadUpdate runs macOS sysctl. */
async function finishDownload({ prepareNow }: { prepareNow: boolean }): Promise<void> {
  updater.autoInstallOnAppQuit = prepareNow
  const announced = once(updater, 'update-downloaded')
  void updater.updateDownloaded(
    { url: new URL('https://example.invalid/Orca.zip'), info: { size: 1 } },
    { downloadedFile: 'Orca.zip' }
  )
  await announced
}

async function failRestart(): Promise<void> {
  await finishDownload({ prepareNow: false })
  updater.quitAndInstall()
  squirrel.emit('error', new Error('staging failed'))
}

it('does not install a later update after a failed Restart', async () => {
  await failRestart()

  await finishDownload({ prepareNow: true })
  squirrel.emit('update-downloaded')

  expect(squirrel.installs).toBe(0)
})

it('installs once when a retried Restart finishes preparing', async () => {
  await failRestart()

  await finishDownload({ prepareNow: false })
  updater.quitAndInstall()
  expect(squirrel.installs).toBe(0)
  squirrel.emit('update-downloaded')
  squirrel.emit('update-downloaded')

  expect(squirrel.installs).toBe(1)
})
