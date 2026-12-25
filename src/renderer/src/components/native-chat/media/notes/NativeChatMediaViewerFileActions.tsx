import { useCopyConfirmation } from '@/hooks/clipboard/use-copy-confirmation'
import { Check, Copy, Download, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  clipboardImageCopyErrorDescription,
  imageCopyFailedMessage
} from '@/lib/clipboard/images/clipboard-image-copy'
import { imageClipboardPngDataUrl } from '@/components/editor/document-images/image-png-export'
import { downloadRemoteNativeChatImageOnClick } from '../images/native-chat-image-download'

/** Open in editor's name: with notes, it says they are added to the message on the way. */
export function nativeChatOpenInEditorLabel(t: Translate, noteCount: number): string {
  return noteCount > 0
    ? t(
        'components.native-chat.notes.openInEditorAddsNotes',
        'Open in editor and add notes to message'
      )
    : t('components.native-chat.notes.openInEditor', 'Open in editor')
}

/** The dock's file actions:Copy and Download for an image, or Open in editor for a video a link
 *  opened (its file opens there; a video is not copied as a picture). */
export function NativeChatMediaViewerFileActions({
  downloadName,
  src,
  onOpenInEditor,
  noteCount = 0
}: {
  downloadName: string | null
  src: string | null
  onOpenInEditor?: () => void
  /** Notes in the viewer: Open in editor adds them to the message first, as Close does. */
  noteCount?: number
}): React.JSX.Element {
  const t = useTranslate()
  if (onOpenInEditor) {
    const label = nativeChatOpenInEditorLabel(t, noteCount)
    return (
      <Button
        type="button"
        onClick={onOpenInEditor}
        aria-label={label}
        title={label}
        variant="media-dock-ghost"
        size="icon-toolbar"
      >
        <ExternalLink className="size-3.5" />
      </Button>
    )
  }
  return (
    <>
      <CopyImageButton key={src} src={src} />
      {downloadName !== null ? (
        <Button
          asChild
          variant="media-dock-ghost"
          size="icon-toolbar"
          aria-disabled={!src}
          className={cn(!src && 'pointer-events-none')}
        >
          <a
            href={src ?? undefined}
            download={downloadName}
            onClick={(event) => downloadRemoteNativeChatImageOnClick(event, src, downloadName)}
            aria-label={t('components.native-chat.notes.download', 'Download')}
            title={t('components.native-chat.notes.download', 'Download')}
          >
            <Download className="size-3.5" />
          </a>
        </Button>
      ) : null}
    </>
  )
}

function CopyImageButton({ src }: { src: string | null }): React.JSX.Element {
  const t = useTranslate()
  const { beginCopy, message, statusRegion } = useCopyConfirmation()
  const copy = async (): Promise<void> => {
    if (!src) {
      return
    }
    const onCopied = beginCopy()
    try {
      const image = new Image()
      image.src = src
      await image.decode()
      await window.api.ui.writeClipboardImage(
        await imageClipboardPngDataUrl(
          src,
          { width: image.naturalWidth, height: image.naturalHeight },
          null
        )
      )
      onCopied(t('components.native-chat.notes.copied', 'Copied as PNG'))
    } catch (error) {
      toast.error(imageCopyFailedMessage(), {
        description: clipboardImageCopyErrorDescription(error)
      })
    }
  }
  return (
    <>
      <Button
        type="button"
        onClick={() => void copy()}
        aria-disabled={!src}
        aria-label={message ?? t('components.native-chat.notes.copy', 'Copy image')}
        title={message ?? t('components.native-chat.notes.copy', 'Copy image')}
        variant="media-dock-ghost"
        size="icon-toolbar"
      >
        {message ? (
          <Check className="size-3.5 text-status-success" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </Button>
      {statusRegion}
    </>
  )
}
