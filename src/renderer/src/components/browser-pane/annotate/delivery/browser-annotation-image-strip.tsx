import { NativeChatImageAttachmentPreview } from '@/components/native-chat/attachments/chips/NativeChatImageAttachmentPreview'
import { useWorktreeImageRuntimeContext } from '@/components/native-chat/media/images/native-chat-image-runtime-context'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'

export function BrowserAnnotationImageStrip({
  worktreeId,
  images,
  onRemove
}: {
  worktreeId: string
  images: NativeChatComposerImageAttachment[]
  onRemove: (id: string) => void
}): React.JSX.Element | null {
  const terminalHost = useWorktreeImageRuntimeContext(worktreeId, images.length > 0)
  if (images.length === 0) {
    return null
  }
  return (
    <div className="mt-2 flex flex-wrap gap-2 pt-1.5 pr-1.5">
      {images.map((image) => (
        <NativeChatImageAttachmentPreview
          key={image.id}
          attachment={image}
          terminalHost={terminalHost}
          onRemove={onRemove}
        />
      ))}
    </div>
  )
}
