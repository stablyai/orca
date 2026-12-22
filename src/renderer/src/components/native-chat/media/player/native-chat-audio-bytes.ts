import { MEDIA_PREVIEW_SCHEME } from '../../../../../../shared/file-preview/media-preview-scheme'
import { AUDIO_WAVEFORM_MAX_BYTES } from '../../../../../../shared/native-chat/media/audio-waveform'

const READ_BYTES = 4 * 1024 * 1024

/** A player URL's bytes, or null past the waveform limit. Media grants allow no fetch, so they read over IPC. */
export async function readNativeChatAudioBytes(
  src: string,
  signal: AbortSignal
): Promise<ArrayBuffer | null> {
  if (!src.startsWith(`${MEDIA_PREVIEW_SCHEME}://`)) {
    const blob = await (await fetch(src, { signal })).blob()
    return blob.size <= AUDIO_WAVEFORM_MAX_BYTES ? blob.arrayBuffer() : null
  }
  const pieces: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  while (total <= AUDIO_WAVEFORM_MAX_BYTES) {
    signal.throwIfAborted()
    const piece = await window.api.fs.readPreviewRange({
      url: src,
      offset: total,
      length: READ_BYTES
    })
    if (piece.byteLength === 0) {
      return new Blob(pieces).arrayBuffer()
    }
    total += piece.byteLength
    pieces.push(new Uint8Array(piece))
  }
  return null
}
