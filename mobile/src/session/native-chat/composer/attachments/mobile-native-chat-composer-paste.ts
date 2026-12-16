import {
  clipboardEventImageFile,
  clipboardEventPromptText,
  type ClipboardEventDataLike
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-clipboard-event'
import { isNativeChatLongPaste } from '../../../../../../src/shared/native-chat/input/composer/native-chat-long-paste'
import type { ClipboardReader } from '../../../../platform/clipboard/clipboard'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import { encodeBase64Bytes } from '../../../../transport/encryption/base64-byte-codec'

/**
 * One image handed to the composer rather than picked: a paste's file (null when WebKit left the bytes out and the
 * shell clipboard holds them), or a sketch drawn in the composer.
 */
export type MobilePastedImages =
  | { readonly file: File | null }
  | { readonly drawn: PickedMobileImage }

type PasteEvent = ClipboardEventDataLike<File> & {
  readonly defaultPrevented: boolean
  preventDefault: () => void
}

/** Raw bytes; the uploader fits them for agents. The clipboard reader is the uploader's, so the composer needs no shell bridge. */
export async function readMobilePastedImages(
  pasted: MobilePastedImages,
  clipboard: Pick<ClipboardReader, 'readImage' | 'contents'>
): Promise<readonly PickedMobileImage[]> {
  if ('drawn' in pasted) {
    return [pasted.drawn]
  }
  const { file } = pasted
  if (file) {
    return [
      { base64: encodeBase64Bytes(new Uint8Array(await file.arrayBuffer())), mime: file.type }
    ]
  }
  if (!(await clipboard.contents()).image) {
    return []
  }
  const image = await clipboard.readImage()
  return image ? [{ base64: image.data }] : []
}

/** Text pastes stay native unless long; images attach as chips like Photos picks. A disabled composer leaves pastes to the field. */
export function mobileNativeChatComposerPasteHandler({
  disabled,
  onPasteImages,
  onAttachPastedText
}: {
  disabled: boolean
  /** Undefined when this chat takes no images. */
  onPasteImages: ((paste: MobilePastedImages) => void) | undefined
  /** Undefined when the host keeps no phone files, so a long paste stays prompt text. */
  onAttachPastedText: ((text: string) => void) | undefined
}): (event: PasteEvent) => void {
  return (event) => {
    if (disabled || event.defaultPrevented) {
      return
    }
    const imageFile = onPasteImages ? clipboardEventImageFile(event) : null
    // A link copied without plain text (iOS share sheet) is still text; an image's source URL is not.
    const listsImage = Array.from(event.clipboardData?.items ?? []).some((item) =>
      item.type.startsWith('image/')
    )
    const text =
      clipboardEventPromptText(event, imageFile !== null) ||
      (listsImage ? '' : (event.clipboardData?.getData('text/uri-list') ?? ''))
    if (text && onAttachPastedText && isNativeChatLongPaste(text)) {
      event.preventDefault()
      onAttachPastedText(text)
    }
    if (!onPasteImages || (text && !imageFile)) {
      return
    }
    if (!text) {
      event.preventDefault()
    }
    // The shell WebView can offer Paste for an image yet leave its bytes out of the event.
    onPasteImages({ file: imageFile })
  }
}
