import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Save dialog on desktop, a download in the web client; `assertCurrent` throws once the preview closed. */
export async function saveNativeChatAttachment(
  name: string,
  chunks: AsyncIterable<Uint8Array>,
  assertCurrent: () => void = () => {}
): Promise<void> {
  if (isWebClientLocation()) {
    const parts: Uint8Array<ArrayBuffer>[] = []
    for await (const bytes of chunks) {
      parts.push(new Uint8Array(bytes))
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
    for await (const bytes of chunks) {
      assertCurrent()
      if (!bytes.length) {
        continue
      }
      await window.api.fs.appendDownloadedFileChunk({
        transferId: output.transferId,
        contentBase64: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
      })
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
