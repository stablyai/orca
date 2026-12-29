import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadClientPageToPath } from '../client-pages/client-page-download-to-path'
import {
  abortClaimedClientDownload,
  beginClientDownload,
  releasePageClaims,
  setClientDownloadClaimant,
  writeClaimedClientDownload
} from './client-download-claims'

describe('streaming claimed client downloads', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'orca-client-download-claims-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('streams chunks to a temp file and removes it before failing on abort', async () => {
    const savePath = path.join(dir, 'saved.bin')
    await writeFile(savePath, 'previous')
    let aborted = false
    let began = false

    const download = downloadClientPageToPath(
      { path: savePath, selector: '#dl' },
      'page-stream-abort',
      async () => {
        began = beginClientDownload('xfer-abort', {
          browserPageId: 'page-stream-abort',
          workspaceId: 'ws-1',
          pageHostGeneration: 1,
          filename: 'saved.bin',
          documentUrl: 'https://example.com',
          agentDownload: true
        })
        expect(began).toBe(true)
        await writeClaimedClientDownload({
          browserPageId: 'page-stream-abort',
          transferId: 'xfer-abort',
          pageHostGeneration: 1,
          contentBase64: Buffer.from('incoming ').toString('base64'),
          offset: 0,
          final: false
        })
        const staged = (await readdir(dir)).filter((name) => name.endsWith('.tmp'))
        expect(staged).toHaveLength(1)
        expect(await readFile(path.join(dir, staged[0]), 'utf8')).toBe('incoming ')
        expect(await readFile(savePath, 'utf8')).toBe('previous')

        aborted = abortClaimedClientDownload('page-stream-abort', 'xfer-abort', 'canceled.')
        expect(aborted).toBe(true)
        return { downloadStarted: true }
      }
    )

    try {
      await expect(download).rejects.toThrow('The download failed: canceled.')
      // Cleanup finishes before the caller wakes up, leaving no temp file or open handle behind.
      expect(await readdir(dir)).toEqual(['saved.bin'])
      expect(await readFile(savePath, 'utf8')).toBe('previous')
    } finally {
      if (began && !aborted) {
        abortClaimedClientDownload('page-stream-abort', 'xfer-abort', 'cleanup.')
        await download.catch(() => {})
      }
    }
  })

  it('discards staged bytes when a page closes with its final write queued', async () => {
    const savePath = path.join(dir, 'saved.bin')
    await writeFile(savePath, 'previous')
    const transfer = {
      browserPageId: 'page-stream-close',
      pageHostGeneration: 1,
      transferId: 'close'
    }

    const download = downloadClientPageToPath(
      { path: savePath, selector: '#dl' },
      transfer.browserPageId,
      async () => {
        expect(
          beginClientDownload(transfer.transferId, {
            ...transfer,
            workspaceId: 'ws-1',
            filename: 'saved.bin',
            documentUrl: 'https://example.com',
            agentDownload: true
          })
        ).toBe(true)
        await writeClaimedClientDownload({
          ...transfer,
          contentBase64: 'QQ==',
          offset: 0,
          final: false
        })
        const finalWrite = writeClaimedClientDownload({
          ...transfer,
          contentBase64: '',
          offset: 1,
          final: true
        })
        releasePageClaims(transfer.browserPageId)
        await finalWrite.catch(() => undefined)
        return { downloadStarted: true }
      }
    )

    await expect(download).rejects.toMatchObject({
      code: 'browser_download_failed'
    })
    expect(await readdir(dir)).toEqual(['saved.bin'])
    expect(await readFile(savePath, 'utf8')).toBe('previous')
  })
})

it('keeps a committed download receipt for its original desktop after a late abort', async () => {
  const started = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  const transfer = { browserPageId: 'confirmed', pageHostGeneration: 1, transferId: 'receipt' }
  const chunk = { ...transfer, contentBase64: 'QQ==', offset: 0, final: true }
  const receipt = { ...chunk, contentBase64: '', confirmOnly: true as const }
  setClientDownloadClaimant(() => ({
    label: 'imported',
    maxBytes: 1,
    confirmsTake: true,
    take: async (_download, _current, beginCommit) => {
      beginCommit?.()
      started.resolve()
      await saved.promise
    }
  }))
  try {
    beginClientDownload(transfer.transferId, {
      ...transfer,
      workspaceId: 'ws',
      filename: 'a.txt',
      documentUrl: 'https://example.com',
      confirmationOwner: 'original'
    })
    const writing = writeClaimedClientDownload(chunk)
    await started.promise
    abortClaimedClientDownload(transfer.browserPageId, transfer.transferId)
    saved.resolve()
    expect(await writing).toEqual({ workspaceRelativePath: 'imported' })
    await expect(writeClaimedClientDownload(receipt, undefined, 'new')).rejects.toThrow(
      'browser_client_download_transfer_settled'
    )
    expect(await writeClaimedClientDownload(receipt, undefined, 'original')).toEqual({
      workspaceRelativePath: 'imported'
    })
  } finally {
    saved.resolve()
    setClientDownloadClaimant(null)
  }
})
