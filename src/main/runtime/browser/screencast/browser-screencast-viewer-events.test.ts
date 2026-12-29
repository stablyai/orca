import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserScreencastResult } from '#shared/browser/runtime/runtime-browser-contracts'
import * as offers from '../../../browser/guest-lifecycle/manager/downloads/browser-download-copy-offers'

vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', async () => {
  const { BrowserPageDownloads } =
    await import('../../../browser/guest-lifecycle/manager/downloads/browser-page-downloads')
  return {
    browserManager: {
      downloads: new BrowserPageDownloads({
        guestIdByPageId: new Map([['page-1', 1]]),
        rendererIdByPageId: new Map(),
        forgetRenderer: () => {},
        closeDownloadOnlyTab: () => null,
        emitPageEvent: () => {},
        rendererForPage: () => null
      })
    }
  }
})

const { browserManager } = await import('../../../browser/guest-lifecycle/manager/browser-manager')
const { startScreencastViewerEvents } = await import('./browser-screencast-viewer-events')

const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function startDownload(downloadId: string, claimLabel: string | null = null) {
  const dir = await mkdtemp(path.join(tmpdir(), 'viewer-download-'))
  dirs.push(dir)
  const savePath = path.join(dir, 'report.txt')
  const downloads = browserManager.downloads
  downloads.track({
    downloadId,
    guestWebContentsId: 1,
    browserTabId: 'page-1',
    rendererWebContentsId: null,
    origin: 'https://example.test',
    filename: 'report.txt',
    totalBytes: null,
    mimeType: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle only calls cancel on the test item.
    item: { cancel: () => {} } as Electron.DownloadItem,
    savePath,
    reservationKey: null,
    clientRoute: null,
    remoteDestination: undefined,
    claimLabel,
    receivedBytes: 0,
    transientState: null,
    terminalEvent: null,
    startedSent: false,
    cleanup: null,
    onFinished: null
  })
  downloads.bindToTab(downloadId, 'page-1')
  return async () => {
    await writeFile(savePath, 'Quarterly report')
    downloads.finish(downloadId, 'completed', null)
  }
}

function openViewer(pairedDeviceId: string, guestWebContentsId = 1) {
  const events: BrowserScreencastResult[] = []
  const stop = startScreencastViewerEvents(
    { guestWebContentsId, browserPageId: 'page-1' },
    { downloads: 1, downloadCopyStreams: 1 },
    { emit: (event) => events.push(event), pairedDeviceId }
  )
  return { events, stop }
}

describe('screencast viewer download events', () => {
  it('never offers a paired device a copy of a download a feature in Orca claimed', async () => {
    const viewer = openViewer('desk-a')
    try {
      const finishPlain = await startDownload('plain')
      await finishPlain()
      await vi.waitFor(() => expect(viewer.events).toHaveLength(2))
      const plain = viewer.events[1]
      expect(plain).toHaveProperty('copyId')
      if (plain?.type === 'downloadFinished' && plain.copyId) {
        offers.releaseBrowserDownloadCopy('desk-a', { copyId: plain.copyId })
      }
      const finishClaimed = await startDownload('claimed', 'Google setup in Orca')
      await finishClaimed()
      expect(viewer.events[3]).toMatchObject({
        type: 'downloadFinished',
        download: { claimLabel: 'Google setup in Orca' }
      })
      expect(viewer.events[3]).not.toHaveProperty('copyId')
    } finally {
      viewer.stop?.()
    }
  })

  it('delivers a download finished between streams only to the returning page and device', async () => {
    const preparation = vi.spyOn(offers, 'prepareBrowserDownloadCopy')
    const first = openViewer('desk-a')
    const finish = await startDownload('switch-tabs')
    expect(first.events[0]).toMatchObject({ type: 'downloadRequested' })
    first.stop?.()
    await finish()
    // Let file inspection finish while the viewer is away, so only the buffered path can deliver.
    await preparation.mock.results[0]?.value
    const other = openViewer('desk-b')
    const replacement = openViewer('desk-a', 2)
    const resumed = openViewer('desk-a')
    try {
      expect(resumed.events).toMatchObject([
        {
          type: 'downloadFinished',
          download: { downloadId: 'switch-tabs', status: 'completed' },
          copyId: expect.any(String)
        }
      ])
      expect(first.events).toHaveLength(1)
      expect(other.events).toEqual([])
      expect(replacement.events).toEqual([])
      const completion = resumed.events[0]
      if (completion?.type !== 'downloadFinished' || !completion.copyId) {
        throw new Error('Missing copy offer')
      }
      await expect(offers.claimBrowserDownloadCopy('desk-b', completion.copyId)).rejects.toThrow(
        'no longer available'
      )
      const { handle } = await offers.claimBrowserDownloadCopy('desk-a', completion.copyId)
      try {
        expect(await handle.readFile('utf8')).toBe('Quarterly report')
      } finally {
        await handle.close()
      }
      resumed.stop?.()
      const rejoined = openViewer('desk-a')
      expect(rejoined.events).toEqual([])
      rejoined.stop?.()
    } finally {
      other.stop?.()
      replacement.stop?.()
      resumed.stop?.()
    }
  })
})
