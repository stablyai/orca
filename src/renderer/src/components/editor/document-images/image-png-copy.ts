import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  clipboardImageCopyErrorDescription,
  imageCopyFailedMessage
} from '@/lib/clipboard/images/clipboard-image-copy'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { imageClipboardPngDataUrl } from './image-png-export'

export async function copyImageAsPng(
  src: string,
  size: PanZoomSize,
  { background, mimeType }: { background?: string; mimeType?: string } = {}
): Promise<void> {
  try {
    await window.api.ui.writeClipboardImage(
      await imageClipboardPngDataUrl(src, size, background ?? null, mimeType)
    )
    toast.success(translate('auto.components.editor.PanZoomImageDialog.copiedPng', 'Copied as PNG'))
  } catch (error) {
    toast.error(imageCopyFailedMessage(), {
      description: clipboardImageCopyErrorDescription(error)
    })
  }
}
