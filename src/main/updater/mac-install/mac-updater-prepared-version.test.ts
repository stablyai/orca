import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const requireHere = createRequire(import.meta.url)
const electronId = createRequire(requireHere.resolve('electron-updater')).resolve('electron')

type Feed = { url: string; headers: Record<string, string> }

/** Squirrel.Mac as MacUpdater sees it: starting a check deletes whatever was prepared before. */
class FakeSquirrel extends EventEmitter {
  prepared: string | null = null
  prepareCalls = 0
  failNextPrepare = false
  private feed: Feed = { url: '', headers: {} }

  setFeedURL(feed: Feed): void {
    this.feed = feed
  }

  async checkForUpdates(): Promise<void> {
    this.prepareCalls += 1
    this.prepared = null
    const response = await fetch(this.feed.url, { headers: this.feed.headers })
    const offer: { url: string } = await response.json()
    const archive = await (await fetch(offer.url)).text()
    if (this.failNextPrepare) {
      this.failNextPrepare = false
      this.emit('error', new Error('could not prepare'))
    } else {
      this.prepared = archive
      this.emit('update-downloaded', {}, '', '', new Date(0), offer.url)
    }
    this.emit('settled')
  }

  quitAndInstall(): void {
    this.emit('installed', this.prepared)
    this.emit('settled')
  }
}

type MacUpdater = EventEmitter & {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  disableDifferentialDownload: boolean
  httpExecutor: object
  logger: null
  setFeedURL: (options: object) => void
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: () => Promise<unknown>
  quitAndInstall: () => void
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

let root: string
let squirrel: FakeSquirrel
let updater: MacUpdater

// vi.mock cannot reach the installed library's own require('electron'), so swap Node's cache entry while it constructs.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-mac-updater-'))
  squirrel = new FakeSquirrel()
  const previous = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: { autoUpdater: squirrel }
  })
  try {
    const library: ElectronUpdater = requireHere('electron-updater')
    const appUpdateConfigPath = join(root, 'app-update.yml')
    writeFileSync(appUpdateConfigPath, 'updaterCacheDirName: cache\n')
    updater = new library.MacUpdater(undefined, {
      version: '1.0.0',
      name: 'Orca',
      isPackaged: true,
      appUpdateConfigPath,
      userDataPath: root,
      baseCachePath: root,
      whenReady: async () => {}
    })
  } finally {
    if (previous) {
      requireHere.cache[electronId] = previous
    } else {
      delete requireHere.cache[electronId]
    }
  }
  updater.logger = null
  updater.autoDownload = false
  updater.disableDifferentialDownload = true
  updater.on('error', () => {})
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

async function download(version: string): Promise<void> {
  updater.httpExecutor = {
    request: async () =>
      JSON.stringify({ version, files: [{ url: `Orca-${version}.zip`, sha512: version }] }),
    download: async (_url: URL, destination: string) => writeFileSync(destination, version)
  }
  updater.setFeedURL({ provider: 'generic', url: 'https://example.invalid' })
  await updater.checkForUpdates()
  await updater.downloadUpdate()
}

const nextSettled = () => new Promise((resolve) => squirrel.once('settled', resolve))

async function downloadAndPrepare(version: string): Promise<void> {
  updater.autoInstallOnAppQuit = true
  const settled = nextSettled()
  await download(version).catch(() => {})
  await settled
}

/** A managing team policy puts off preparation until Restart. */
async function downloadUnderPolicy(version: string): Promise<void> {
  updater.autoInstallOnAppQuit = false
  await download(version)
}

async function restart(): Promise<string | null> {
  const installed = once(squirrel, 'installed')
  updater.quitAndInstall()
  return (await installed)[0]
}

it('installs the chosen version when an older one is already prepared', async () => {
  await downloadAndPrepare('1.1.0')
  await downloadUnderPolicy('1.2.0')
  expect(await restart()).toBe('1.2.0')
})

it('reuses the prepared archive when it is chosen again after another download', async () => {
  await downloadAndPrepare('1.1.0')
  await downloadUnderPolicy('1.2.0')
  await downloadUnderPolicy('1.1.0')
  expect(await restart()).toBe('1.1.0')
  expect(squirrel.prepareCalls).toBe(1)
})

it('prepares again after a failed handover removed the prepared archive', async () => {
  await downloadAndPrepare('1.1.0')
  squirrel.failNextPrepare = true
  await downloadAndPrepare('1.2.0')
  await downloadUnderPolicy('1.1.0')
  expect(await restart()).toBe('1.1.0')
})

it('prepares again after a failed Restart removed the prepared archive', async () => {
  await downloadAndPrepare('1.1.0')
  await downloadUnderPolicy('1.2.0')
  squirrel.failNextPrepare = true
  const settled = nextSettled()
  updater.quitAndInstall()
  await settled
  await downloadUnderPolicy('1.1.0')
  expect(await restart()).toBe('1.1.0')
  expect(squirrel.prepareCalls).toBe(3)
})
