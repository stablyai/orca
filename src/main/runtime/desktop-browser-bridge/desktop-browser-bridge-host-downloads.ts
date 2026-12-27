/** `download --path` on a desktop tab: the desktop streams the file back and this host saves it at the path, which the desktop never learns. */
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { BrowserError } from '../../browser/browser-error'
import {
  durableWriteTempPath,
  openDurableFileWrite,
  type DurableFileStream
} from '../../filesystem/durable-file-write'
import { BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES } from '../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import type {
  DesktopBrowserBridgeDownloadAbortParams,
  DesktopBrowserBridgeDownloadWriteParams
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-file-transfer-protocol'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'

// Bounds concurrent in-flight temporary download files per attachment.
const MAX_DOWNLOADS_PER_ATTACHMENT = 4

type ExpectedDownload = {
  attachmentId: string
  savePath: string
  stream: DurableFileStream | null
  received: number
  canceled: boolean
  /** Serializes chunk writes, final commit, and temp-file cleanup for this transfer. */
  operations: Promise<void>
  /** Why saving failed, for a command still waiting on it. */
  failure: string | null
}

export class DesktopBrowserBridgeHostDownloads {
  private readonly downloads = new Map<string, ExpectedDownload>()
  // Canceled transfers still closing their temp files still count toward the attachment cap.
  private readonly draining = new Set<ExpectedDownload>()

  /** Forwards the command with a transfer id the desktop streams the file back under. */
  async forward(
    attachmentId: string,
    savePath: string,
    forwardCommand: (transferId: string) => Promise<unknown>
  ): Promise<{ path: string }> {
    let waiting = 0
    for (const download of this.downloads.values()) {
      waiting += download.attachmentId === attachmentId ? 1 : 0
    }
    for (const download of this.draining) {
      waiting += download.attachmentId === attachmentId ? 1 : 0
    }
    if (waiting >= MAX_DOWNLOADS_PER_ATTACHMENT) {
      throw new BrowserError(
        'browser_download_busy',
        'Too many downloads from this host are still in progress on the desktop.'
      )
    }
    const transferId = randomUUID()
    const download: ExpectedDownload = {
      attachmentId,
      savePath,
      stream: null,
      received: 0,
      canceled: false,
      operations: Promise.resolve(),
      failure: null
    }
    this.downloads.set(transferId, download)
    try {
      await forwardCommand(transferId)
    } catch (error) {
      const code = error instanceof BrowserError ? error.code : null
      // The desktop keeps downloading and still streams the file here when it finishes.
      if (code === 'browser_download_in_progress') {
        throw new BrowserError(
          code,
          `The download is still in progress and will be saved to ${savePath}.`
        )
      }
      // Do not block a timeout, user cancellation, or disconnect behind a stalled disk write.
      if (
        code === 'browser_timeout' ||
        code === 'browser_aborted' ||
        code === DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
      ) {
        void this.cancel(transferId, download)
        throw error
      }
      await this.cancel(transferId, download)
      if (code === 'browser_download_failed' && download.failure) {
        throw new BrowserError(code, download.failure)
      }
      throw error
    }
    await this.cancel(transferId, download)
    return { path: savePath }
  }

  /** The final write is acknowledged only once the file is saved, so the desktop reports it truthfully. */
  async write(chunk: DesktopBrowserBridgeDownloadWriteParams): Promise<{ path?: string }> {
    const download = this.downloads.get(chunk.transferId)
    if (!download || download.attachmentId !== chunk.attachmentId) {
      throw new Error('desktop_browser_bridge_download_unknown')
    }
    return this.serialize(download, () => this.writeSerialized(chunk, download))
  }

  abort(params: DesktopBrowserBridgeDownloadAbortParams): boolean {
    const download = this.downloads.get(params.transferId)
    if (!download || download.attachmentId !== params.attachmentId) {
      return false
    }
    void this.cancel(params.transferId, download)
    return true
  }

  detach(attachmentId: string): void {
    for (const [transferId, download] of this.downloads) {
      if (download.attachmentId === attachmentId) {
        void this.cancel(transferId, download)
      }
    }
  }

  private async writeSerialized(
    chunk: DesktopBrowserBridgeDownloadWriteParams,
    download: ExpectedDownload
  ): Promise<{ path?: string }> {
    if (!this.isLive(chunk.transferId, download)) {
      throw new Error('desktop_browser_bridge_download_unknown')
    }
    if (chunk.offset !== download.received) {
      await this.fail(chunk.transferId, download, 'the download stream broke.')
      throw new Error('desktop_browser_bridge_download_out_of_order')
    }
    const bytes = Buffer.from(chunk.contentBase64, 'base64')
    const nextReceived = download.received + bytes.byteLength
    if (nextReceived > BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES) {
      await this.fail(chunk.transferId, download, 'the file is larger than 64 MB.')
      throw new Error('desktop_browser_bridge_download_too_large')
    }
    try {
      let stream = download.stream
      if (!stream) {
        await mkdir(path.dirname(download.savePath), { recursive: true })
        if (!this.isLive(chunk.transferId, download)) {
          throw new Error('desktop_browser_bridge_download_unknown')
        }
        // Through a temp file, so a failed save leaves any earlier file at the path intact.
        stream = await openDurableFileWrite(
          durableWriteTempPath(download.savePath),
          download.savePath
        )
        download.stream = stream
        if (!this.isLive(chunk.transferId, download)) {
          throw new Error('desktop_browser_bridge_download_unknown')
        }
      }
      if (bytes.byteLength > 0) {
        await stream.write(bytes)
      }
      download.received = nextReceived
      if (!chunk.final) {
        if (!this.isLive(chunk.transferId, download)) {
          throw new Error('desktop_browser_bridge_download_unknown')
        }
        return {}
      }
      // Committed just before the rename, so an abort from then on finds nothing to cancel.
      let committed = false
      const commit = (): boolean => {
        if (!committed && this.isLive(chunk.transferId, download)) {
          committed = true
          this.forget(chunk.transferId, download)
        }
        return committed
      }
      download.stream = null
      const saved = await stream.commit(commit)
      if (!saved) {
        throw new Error('desktop_browser_bridge_download_unknown')
      }
    } catch (error) {
      if (
        download.canceled ||
        (error instanceof Error && error.message === 'desktop_browser_bridge_download_unknown')
      ) {
        await this.cleanupStream(download)
        this.forget(chunk.transferId, download)
        throw new Error('desktop_browser_bridge_download_unknown')
      }
      await this.fail(
        chunk.transferId,
        download,
        `Could not save the download to ${download.savePath}: ${String(error)}`
      )
      throw error
    }
    this.forget(chunk.transferId, download)
    return { path: download.savePath }
  }

  private isLive(transferId: string, download: ExpectedDownload): boolean {
    return !download.canceled && this.downloads.get(transferId) === download
  }

  private serialize<T>(download: ExpectedDownload, operation: () => Promise<T>): Promise<T> {
    const running = download.operations.then(operation, operation)
    download.operations = running.then(
      () => undefined,
      () => undefined
    )
    return running
  }

  private cancel(transferId: string, download: ExpectedDownload): Promise<void> {
    download.canceled = true
    this.forget(transferId, download)
    this.draining.add(download)
    return this.serialize(download, async () => {
      try {
        await this.cleanupStream(download)
      } finally {
        this.draining.delete(download)
      }
    })
  }

  // The waiting command still holds the record, so it can read why.
  private async fail(
    transferId: string,
    download: ExpectedDownload,
    failure: string
  ): Promise<void> {
    download.failure = failure
    download.canceled = true
    this.forget(transferId, download)
    this.draining.add(download)
    try {
      await this.cleanupStream(download)
    } finally {
      this.draining.delete(download)
    }
  }

  private async cleanupStream(download: ExpectedDownload): Promise<void> {
    const stream = download.stream
    download.stream = null
    if (stream) {
      await stream.abort().catch(() => {})
    }
  }

  private forget(transferId: string, download: ExpectedDownload): void {
    if (this.downloads.get(transferId) === download) {
      this.downloads.delete(transferId)
    }
  }
}
