import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip'
import { ImagePreviewTooltipContent } from '@/components/editor/document-images/ImagePreviewTooltipContent'
import { useTranslate } from '@/i18n/use-translate'
import { jiraImageReference } from '../../../../../../shared/jira/jira-attachment-image'
import type { NativeChatNotesSource } from '../notes/native-chat-media-notes'
import {
  downloadRemoteNativeChatImageOnClick,
  imageDownloadName
} from './native-chat-image-download'

/** Preview toolbar Download for an image that has loaded. */
export function NativeChatImageDownloadButton({
  src,
  title,
  source
}: {
  src: string
  title: string
  source: Pick<NativeChatNotesSource, 'path' | 'url'>
}): React.JSX.Element | null {
  const t = useTranslate()
  // Why: a cross-origin Jira attachment anchor ignores `download`, so the button would do nothing.
  if (jiraImageReference(src) !== null) {
    return null
  }
  const label = t('components.native-chat.notes.download', 'Download')
  const name = imageDownloadName(title, source)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button asChild variant="ghost" size="icon-sm">
          <a
            href={src}
            download={name}
            onClick={(event) => downloadRemoteNativeChatImageOnClick(event, src, name)}
            aria-label={label}
          >
            <Download />
          </a>
        </Button>
      </TooltipTrigger>
      <ImagePreviewTooltipContent side="bottom" sideOffset={4}>
        {label}
      </ImagePreviewTooltipContent>
    </Tooltip>
  )
}
