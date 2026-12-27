import { layOutNativeChatNoteBadges } from './native-chat-note-badges'
import { nativeChatNoteImageSize, type NativeChatMediaNote } from './native-chat-media-notes'
import { GENERATED_NOTE_IMAGE_MAX_BYTES } from '../../../../../../shared/native-chat/media-notes/generated-note-image'

// Drawn into the image the agent receives, so these are fixed colors rather than theme tokens.
const MARK_BLUE = '#2f5bd3'
const MARK_FILL = 'rgba(47, 91, 211, 0.16)'
const MARK_EDGE = '#ffffff'

/** Smaller steps tried when a marked image encodes over the byte budget. */
const FIT_STEPS = 4
const FIT_SCALE = 0.75

/** Draws `source` with each note's numbered mark into a PNG within the edge and byte limits agents
 *  accept; an image that encodes too large is drawn again smaller. */
export async function drawNativeChatNotesImage(
  source: ImageBitmapSource,
  sourceSize: { width: number; height: number },
  notes: readonly NativeChatMediaNote[]
): Promise<Blob> {
  let { width, height } = nativeChatNoteImageSize(sourceSize.width, sourceSize.height)
  for (let step = 0; ; step += 1) {
    const blob = await drawNotesImageAt(source, width, height, notes)
    if (blob.size <= GENERATED_NOTE_IMAGE_MAX_BYTES) {
      return blob
    }
    if (step >= FIT_STEPS) {
      throw new Error('The marked image is too large to send.')
    }
    width = Math.max(1, Math.round(width * FIT_SCALE))
    height = Math.max(1, Math.round(height * FIT_SCALE))
  }
}

async function drawNotesImageAt(
  source: ImageBitmapSource,
  width: number,
  height: number,
  notes: readonly NativeChatMediaNote[]
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas drawing is unavailable.')
    }
    // Decoded straight to the output size: a full-size second decode of a large source would cost
    // up to ~160 MB more at 33 MP (measured), this costs about the output's own size.
    const bitmap = await createImageBitmap(source, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high'
    })
    try {
      context.drawImage(bitmap, 0, 0)
    } finally {
      bitmap.close()
    }
    const unit = Math.max(width, height) / 1000
    const radius = Math.max(9, 14 * unit)
    context.strokeStyle = MARK_BLUE
    context.lineWidth = Math.max(2, 3 * unit)
    for (const { mark } of notes) {
      if (mark.kind === 'box') {
        const box = [
          mark.x * width,
          mark.y * height,
          mark.width * width,
          mark.height * height
        ] as const
        context.fillStyle = MARK_FILL
        context.fillRect(...box)
        context.strokeRect(...box)
      }
    }
    // Every line before any number, so none crosses one.
    const badges = layOutNativeChatNoteBadges(
      notes,
      { width, height },
      { unit: radius / 10, inside: true }
    )
    for (const { x, y, spot } of badges) {
      context.beginPath()
      context.moveTo(spot.x, spot.y)
      context.lineTo(x, y)
      context.stroke()
    }
    context.lineWidth = Math.max(2, 2.5 * unit)
    context.strokeStyle = MARK_EDGE
    context.font = `600 ${Math.round(radius * 1.15)}px system-ui, sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    for (const [index, { x, y, width: across }] of badges.entries()) {
      context.beginPath()
      context.roundRect(x - across / 2, y - radius, across, radius * 2, radius)
      context.fillStyle = MARK_BLUE
      context.fill()
      context.stroke()
      context.fillStyle = MARK_EDGE
      context.fillText(String(notes[index]!.number), x, y + radius * 0.05)
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error('The marked image could not be encoded.')),
        'image/png'
      )
    )
  } finally {
    // Release the backing store at once rather than waiting for collection.
    canvas.width = 0
    canvas.height = 0
  }
}
