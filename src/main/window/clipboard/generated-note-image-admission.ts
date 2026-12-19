import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import { generatedNoteImageLayout } from '../../../shared/native-chat/media-notes/generated-note-image'
import { admitNativeChatMediaWork } from '../capture/native-chat-media-admission'

/** Whether `bytes` is a whole notes PNG whose image data decodes to exactly its rows: complete
 *  chunks (see `generatedNoteImageLayout`), then a zlib stream that is neither cut off nor longer
 *  than the image, with a valid filter byte on every row. */
const inflateAsync = promisify(inflate)

export async function isAdmissibleGeneratedNoteImage(bytes: unknown): Promise<boolean> {
  const layout = generatedNoteImageLayout(bytes)
  if (!layout) {
    return false
  }
  let raw: Buffer
  try {
    // Bounded by the image's own size, so a small stream can't expand into a large allocation; off
    // the main thread, on libuv's pool.
    raw = await inflateAsync(Buffer.concat(layout.data), { maxOutputLength: layout.rawByteLength })
  } catch {
    return false
  }
  if (raw.length !== layout.rawByteLength) {
    return false
  }
  const rowLength = layout.rawByteLength / layout.height
  for (let row = 0; row < raw.length; row += rowLength) {
    if (raw[row] > 4) {
      return false
    }
  }
  return true
}

/** Runs `work` after every earlier notes-image save and video frame capture has finished: one
 *  admission for both, so at most one decoded check, write or capture is in flight however many
 *  viewers send at once. */
export function queueGeneratedNoteImageSave<T>(work: () => Promise<T>): Promise<T> {
  return admitNativeChatMediaWork(work)
}

/** Checks a drawn notes image and saves it with `save`, one at a time across every window; refuses
 *  anything but a whole notes PNG. */
export function saveGeneratedNoteImage<T>(
  png: unknown,
  save: (bytes: Buffer) => Promise<T>
): Promise<T> {
  return queueGeneratedNoteImageSave(async () => {
    if (!(png instanceof Uint8Array) || !(await isAdmissibleGeneratedNoteImage(png))) {
      throw new Error('Notes image is not a PNG Quibo can save.')
    }
    return save(Buffer.from(png))
  })
}
