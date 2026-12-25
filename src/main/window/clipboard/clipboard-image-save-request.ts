import { pasteEventImagePng, readClipboardImagePng } from './clipboard-image-save-source'
import { settleMacClipboard } from './clipboard-mac-settle'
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
  // The paste event's own picture wins: the clipboard may hold a newer image by now.
  let png = await pasteEventImagePng(args?.eventImageBytes)
  if (!png) {
    if (args?.settleFirst) {
      await settleMacClipboard('links', 'image')
    }
    png = await readClipboardImagePng()
  }
  return png ? save(png) : null
}
