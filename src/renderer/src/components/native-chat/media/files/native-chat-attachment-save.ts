import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { attachmentTextBytes } from '../../../../../../shared/attachment-text/attachment-text-source'

/** Save dialog on desktop, a download in the web client; chunks are bytes or base64 that decodes alone.
 *  `assertCurrent` throws once the preview closed. */
export async function saveNativeChatAttachment(
  name: string,
  chunks: Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array>,
  assertCurrent: () => void = () => {}
): Promise<void> {
  if (isWebClientLocation()) {
    const parts: Uint8Array<ArrayBuffer>[] = []
    for await (const chunk of chunks) {
      parts.push(typeof chunk === 'string' ? attachmentTextBytes(chunk) : new Uint8Array(chunk))
    }
    assertCurrent()
    downloadNativeChatBlob(new Blob(parts), name)
    return
  }
  const output = await window.api.fs.startDownloadedFile({ suggestedName: name })
  if (output.canceled) {
    return
  }
  let finished = false
  try {
    for await (const chunk of chunks) {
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

/** Hands a blob to the browser's downloads as `name`. */
export function downloadNativeChatBlob(blob: Blob, name: string): void {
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
