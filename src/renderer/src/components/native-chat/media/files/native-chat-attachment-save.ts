import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { base64Bytes } from './native-chat-attachment-file-read'

/** Save dialog on desktop, a download in the web client; `assertCurrent` throws once the preview closed. */
export async function saveNativeChatAttachment(
  name: string,
  base64Chunks: AsyncIterable<string>,
  assertCurrent: () => void = () => {}
): Promise<void> {
  if (isWebClientLocation()) {
    const parts: Uint8Array<ArrayBuffer>[] = []
    for await (const chunk of base64Chunks) {
      parts.push(base64Bytes(chunk))
    }
    assertCurrent()
    const url = URL.createObjectURL(new Blob(parts))
    try {
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name
      anchor.click()
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }
    return
  }
  const output = await window.api.fs.startDownloadedFile({ suggestedName: name })
  if (output.canceled) {
    return
  }
  let finished = false
  try {
    for await (const contentBase64 of base64Chunks) {
      assertCurrent()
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
