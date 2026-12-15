import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { attachmentTextBytes } from '../../../../../../shared/attachment-text/attachment-text-source'

function downloadBlobInBrowser(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

/** Save dialog on desktop, a download in the web client; chunks are bytes, base64, or a held Blob.
 *  `assertCurrent` throws once the preview closed. */
export async function saveNativeChatAttachment(
  name: string,
  chunks: Blob | Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array>,
  assertCurrent: () => void = () => {}
): Promise<void> {
  if (isWebClientLocation()) {
    if (chunks instanceof Blob) {
      assertCurrent()
      downloadBlobInBrowser(name, chunks)
      return
    }
    const parts: Uint8Array<ArrayBuffer>[] = []
    for await (const chunk of chunks) {
      parts.push(typeof chunk === 'string' ? attachmentTextBytes(chunk) : new Uint8Array(chunk))
    }
    assertCurrent()
    downloadBlobInBrowser(name, new Blob(parts))
    return
  }
  const readableChunks: Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array> =
    chunks instanceof Blob ? [new Uint8Array(await chunks.arrayBuffer())] : chunks
  const output = await window.api.fs.startDownloadedFile({ suggestedName: name })
  if (output.canceled) {
    return
  }
  let finished = false
  try {
    for await (const chunk of readableChunks) {
      assertCurrent()
      const contentBase64 =
        typeof chunk === 'string'
          ? chunk
          : btoa(Array.from(chunk, (byte) => String.fromCharCode(byte)).join(''))
      if (contentBase64) {
        await window.api.fs.appendDownloadedFileChunk({
          transferId: output.transferId,
          contentBase64
        })
      }
    }
    assertCurrent()
    await window.api.fs.finishDownloadedFile({ transferId: output.transferId })
    finished = true
  } finally {
    if (!finished) {
      await window.api.fs.cancelDownloadedFile({ transferId: output.transferId }).catch(() => {})
    }
  }
}
