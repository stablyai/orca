import { sanitizeAgentSessionAttachmentName } from '../../../../../../shared/agent-session/agent-session-attachments'
import { readBrowserAttachmentFile } from '../../../../lib/files/drop/browser-attachment-files'

export function nativeChatImageDragProps(
  displayed: string,
  original: string | undefined,
  blob: Blob | undefined,
  source: string,
  label: string
): Pick<React.ImgHTMLAttributes<HTMLImageElement>, 'draggable' | 'onDragStart'> {
  if (original && displayed === original) {
    return { draggable: true }
  }
  if (!original || !blob) {
    return { draggable: false, onDragStart: (event) => event.preventDefault() }
  }
  return {
    draggable: true,
    onDragStart: (event) => dragOriginalImage(event, original, blob, source, label)
  }
}

function dragOriginalImage(
  event: React.DragEvent<HTMLImageElement>,
  original: string,
  blob: Blob,
  source: string,
  label: string
): void {
  const { currentTarget, dataTransfer } = event
  const file = readBrowserAttachmentFile(source)
  const type = blob.type.split(';', 1)[0].trim()
  const extension = type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)
  const stem = (file?.name ?? label).replace(/\.(?:jpe?g|png|bmp|webp|gif)$/i, '')
  const name = sanitizeAgentSessionAttachmentName(`${stem}.${extension}`)
  // The browser seeds image drags with the rendered thumbnail, including its HTML and file data.
  dataTransfer.items.clear()
  dataTransfer.setData('text/uri-list', original)
  dataTransfer.setData('text/plain', original)
  dataTransfer.setData('DownloadURL', `${type}:${name}:${original}`)
  dataTransfer.items.add(file ?? new File([blob], name, { type }))
  dataTransfer.setDragImage(
    currentTarget,
    currentTarget.naturalWidth / 2,
    currentTarget.naturalHeight / 2
  )
}
