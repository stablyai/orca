import { pasteEventImagePng, readClipboardImagePng } from './clipboard-image-save-source'
import { saveGeneratedNoteImage } from './generated-note-image-admission'
import type { SaveClipboardImageAsTempFileArgs } from './clipboard-image-temp-file'

/** The image a save-image request names, saved with `save`: a generated notes image sent as its
 *  bytes, the paste event's own picture, or the native clipboard's image. Null when none exists. */
export async function saveRequestedClipboardImage(
  args: SaveClipboardImageAsTempFileArgs | undefined,
  save: (png: Buffer) => Promise<string>
): Promise<string | null> {
  // Notes images arrive as bytes, so the user's clipboard is never read or overwritten.
  if (args?.png !== undefined) {
    return saveGeneratedNoteImage(args.png, save)
  }
  // The renderer sends the paste event's own picture only after a native read found none.
  const png =
    args?.eventImageBytes === undefined
      ? await readClipboardImagePng()
      : await pasteEventImagePng(args.eventImageBytes)
  return png ? save(png) : null
}
