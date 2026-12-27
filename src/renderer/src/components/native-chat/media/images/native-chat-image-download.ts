import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  filePreviewExtension,
  filePreviewForPath,
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES
} from '../../../../../../shared/file-preview/file-preview-kind'
import { downloadNativeChatBlob } from '../files/native-chat-attachment-save'
import type { NativeChatNotesSource } from '../notes/native-chat-media-notes'
import { isHttpImageSrc, readImageBlob } from './native-chat-image-copy'

/** A filename that keeps the image readable when the displayed name has no extension. */
export function imageDownloadName(
  title: string,
  source: Pick<NativeChatNotesSource, 'path' | 'url'>
): string {
  const name = title.trim() || 'Image'
  if (filePreviewForPath(name)?.kind === 'image') {
    return name
  }
  const extension = sourceImageExtension(source.path) || sourceImageExtension(source.url)
  return `${name}${extension}`
}

function sourceImageExtension(source = ''): string {
  const dataMime = /^data:(image\/[^;,]+)/i.exec(source)?.[1]
  if (dataMime) {
    return imageMimeExtension(dataMime)
  }
  const path = isHttpImageSrc(source) ? source.replace(/[?#].*$/s, '') : source
  return filePreviewForPath(path)?.kind === 'image' ? filePreviewExtension(path) : ''
}

/** The previewable extension for a MIME type such as `image/png; q=1`, or '' when unknown. */
function imageMimeExtension(mime: string): string {
  const type = mime.split(';', 1)[0].trim().toLowerCase()
  const extensions = Object.keys(IMAGE_AND_PDF_PREVIEW_MIME_TYPES)
  return extensions.find((ext) => IMAGE_AND_PDF_PREVIEW_MIME_TYPES[ext] === type) ?? ''
}

/** The name a fetched remote image is saved under, ending in an image extension; null if none fits. */
export function remoteImageSaveName(name: string, mime: string): string | null {
  if (!mime.startsWith('image/')) {
    return null
  }
  const saved =
    filePreviewForPath(name)?.kind === 'image' ? name : `${name}${imageMimeExtension(mime)}`
  return filePreviewForPath(saved)?.kind === 'image' ? saved : null
}

/** Download link click: a remote original is saved through a same-origin blob, since Chromium
 *  ignores `download` across origins; a failed or non-image read opens it in the system browser. */
export function downloadRemoteNativeChatImageOnClick(
  event: { preventDefault: () => void },
  src: string | null,
  name: string
): void {
  if (!src || !isHttpImageSrc(src)) {
    return
  }
  event.preventDefault()
  const openInSystemBrowser = (): void => {
    openAppHttpLink(src, { destination: 'system' })
  }
  void readImageBlob(src)
    .then((blob) => {
      // Why: agent-chosen names such as Setup.exe must not keep a non-image extension.
      const savedName = remoteImageSaveName(name, blob.type)
      return savedName ? downloadNativeChatBlob(blob, savedName) : openInSystemBrowser()
    })
    .catch(openInSystemBrowser)
}
