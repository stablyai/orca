import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { BLOB_DOWNLOAD_MAX_BYTES, createWebDownloadMethods } from './web-browser-file-download'

type ToastOptions = { action: { onClick: () => void } }

const toastMock = vi.hoisted(() => vi.fn<(message: string, options: ToastOptions) => void>())

vi.mock('sonner', () => ({ toast: toastMock }))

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

  it('stops buffering a picker-less download once it outgrows tab memory', async () => {
    const methods = createWebDownloadMethods()
    const started = await methods.startDownloadedFile({ suggestedName: 'huge.bin' })
    if (started.canceled) {
      throw new Error('expected a started download')
    }
    const chunk = encodeBase64Bytes(new Uint8Array(BLOB_DOWNLOAD_MAX_BYTES / 4))
    for (let i = 0; i < 4; i += 1) {
      await methods.appendDownloadedFileChunk({
        transferId: started.transferId,
        contentBase64: chunk
      })
    }

    await expect(
      methods.appendDownloadedFileChunk({ transferId: started.transferId, contentBase64: 'AA==' })
    ).rejects.toThrow('too large')
    await expect(methods.finishDownloadedFile({ transferId: started.transferId })).rejects.toThrow(
      'Download is no longer in progress'
    )
  })

  it('asks for a fresh click when the picker gesture expired instead of buffering in memory', async () => {
    const sink = stubSavePicker('big.iso')
    const realPicker = Reflect.get(globalThis, 'showSaveFilePicker')
    let calls = 0
    vi.stubGlobal('showSaveFilePicker', async (options: { suggestedName: string }) => {
      calls += 1
      if (calls === 1) {
        throw new DOMException('Must be handling a user gesture', 'SecurityError')
      }
      return realPicker(options)
    })
    toastMock.mockImplementationOnce((_message, options) => options.action.onClick())

    const started = await createWebDownloadMethods().startDownloadedFile({
      suggestedName: 'big.iso'
    })

    expect(started).toMatchObject({ canceled: false, destinationPath: 'big.iso' })
    expect(calls).toBe(2)
    expect(sink.written).toEqual([])
  })
})
