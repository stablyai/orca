import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { createWebDownloadMethods } from './web-browser-file-download'

function stubSavePicker(pickedName: string): {
  written: Uint8Array[]
  closed: () => boolean
  aborted: () => boolean
} {
  const written: Uint8Array[] = []
  let closed = false
  let aborted = false
  vi.stubGlobal('showSaveFilePicker', async () => ({
    name: pickedName,
    createWritable: async () => ({
      write: async (data: Uint8Array) => {
        written.push(data)
      },
      close: async () => {
        closed = true
      },
      abort: async () => {
        aborted = true
      }
    })
  }))
  return { written, closed: () => closed, aborted: () => aborted }
}

describe('web download methods', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes decoded chunks in order to the file named in the picker', async () => {
    const sink = stubSavePicker('renamed.pdf')
    const methods = createWebDownloadMethods()
    const first = Uint8Array.from([0, 255, 10, 13])
    const second = Uint8Array.from([128, 1])

    const started = await methods.startDownloadedFile({ suggestedName: 'report.pdf' })
    if (started.canceled) {
      throw new Error('expected a started download')
    }
    await methods.appendDownloadedFileChunk({
      transferId: started.transferId,
      contentBase64: encodeBase64Bytes(first)
    })
    await methods.appendDownloadedFileChunk({
      transferId: started.transferId,
      contentBase64: encodeBase64Bytes(second)
    })
    const finished = await methods.finishDownloadedFile({ transferId: started.transferId })

    expect(finished).toEqual({ canceled: false, destinationPath: 'renamed.pdf' })
    expect(sink.written).toEqual([first, second])
    expect(sink.closed()).toBe(true)
  })

  it('aborts the picked file when the transfer is cancelled', async () => {
    const sink = stubSavePicker('big.zip')
    const methods = createWebDownloadMethods()

    const started = await methods.startDownloadedFile({ suggestedName: 'big.zip' })
    if (started.canceled) {
      throw new Error('expected a started download')
    }
    await methods.cancelDownloadedFile({ transferId: started.transferId })

    expect(sink.aborted()).toBe(true)
    await expect(
      methods.appendDownloadedFileChunk({ transferId: started.transferId, contentBase64: '' })
    ).rejects.toThrow('Download is no longer in progress')
  })

  it('reports a dismissed picker as cancelled', async () => {
    vi.stubGlobal('showSaveFilePicker', async () => {
      throw new DOMException('dismissed', 'AbortError')
    })

    const result = await createWebDownloadMethods().startDownloadedFile({ suggestedName: 'a.txt' })

    expect(result).toEqual({ canceled: true })
  })

  it('fails instead of saving elsewhere when the picked file cannot be opened', async () => {
    vi.stubGlobal('showSaveFilePicker', async () => ({
      name: 'renamed.pdf',
      createWritable: async () => {
        throw new DOMException('read-only folder', 'NotAllowedError')
      }
    }))

    await expect(
      createWebDownloadMethods().startDownloadedFile({ suggestedName: 'report.pdf' })
    ).rejects.toThrow('read-only folder')
  })
})
