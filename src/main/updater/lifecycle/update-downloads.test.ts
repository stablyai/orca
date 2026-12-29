import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from './updater-setup'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'

const feedState = {
  tags: ['v1.4.325']
}

const feedUrls: string[] = []
const downloadUrls: string[] = []
let currentFeedUrl = ''
let nextDownloadFailure: Error | null = null
let emitErrorBeforeReject = false

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('./electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: feedState.tags })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))

const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: (options: { url: string }) => {
    currentFeedUrl = options.url
    feedUrls.push(options.url)
  },
  checkForUpdates: async () => {
    const match = currentFeedUrl.match(/\/download\/v([^/]+)$/)
    const version = match?.[1] ?? '1.4.325'
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version })
  },
  downloadUpdate: async () => {
    downloadUrls.push(currentFeedUrl)
    if (nextDownloadFailure) {
      const error = nextDownloadFailure
      nextDownloadFailure = null
      if (emitErrorBeforeReject) {
        jsUpdater.emit('error', error)
      }
      throw error
    }
    return []
  },
  quitAndInstall: vi.fn()
})

const originalPlatform = process.platform
let updater: UpdaterSetup

function makeHttp404Error(message: string): Error {
  return Object.assign(new Error(message), {
    name: 'HttpError',
    statusCode: 404,
    code: 'HTTP_ERROR_404'
  })
}

async function flushAsync(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.useFakeTimers({ now: 0 })
  feedState.tags = ['v1.4.325']
  feedUrls.length = 0
  downloadUrls.length = 0
  currentFeedUrl = ''
  nextDownloadFailure = null
  emitErrorBeforeReject = false

  updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
  updater.checkForUpdatesFromMenu()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.325' })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const emitter of [autoUpdater, app, powerMonitor, jsUpdater]) {
    emitter.removeAllListeners()
  }
  vi.clearAllMocks()
  beginMacUpdateDownload()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it('re-checks the release feed on retry after a 404 download rejection so a newer release is offered', async () => {
  nextDownloadFailure = makeHttp404Error('404 Not Found\nHeaders: {}')
  updater.downloadUpdate()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })
  expect(downloadUrls).toEqual(['https://github.com/stablyai/orca/releases/download/v1.4.325'])

  feedState.tags = ['v1.4.326']
  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual(['https://github.com/stablyai/orca/releases/download/v1.4.325'])
  expect(feedUrls.at(-1)).toBe('https://github.com/stablyai/orca/releases/download/v1.4.326')
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.326' })
})

it('re-checks the release feed on retry when an HTTP/2 404 error event precedes rejection', async () => {
  emitErrorBeforeReject = true
  nextDownloadFailure = makeHttp404Error('404 \nHeaders: {}')
  updater.downloadUpdate()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })

  feedState.tags = ['v1.4.326']
  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual(['https://github.com/stablyai/orca/releases/download/v1.4.325'])
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.326' })
})

it('re-checks the release feed on retry after ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', async () => {
  emitErrorBeforeReject = true
  nextDownloadFailure = Object.assign(
    new Error('Cannot find latest-mac.yml in the latest release artifacts'),
    { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }
  )
  updater.downloadUpdate()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })

  feedState.tags = ['v1.4.326']
  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual(['https://github.com/stablyai/orca/releases/download/v1.4.325'])
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.326' })
})

it('keeps retrying the pinned download directly after a transient network error', async () => {
  nextDownloadFailure = new Error('net::ERR_CONNECTION_RESET')
  updater.downloadUpdate()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })

  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual([
    'https://github.com/stablyai/orca/releases/download/v1.4.325',
    'https://github.com/stablyai/orca/releases/download/v1.4.325'
  ])
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.325' })
})
