import { useTranslate } from '@/i18n/use-translate'
import type { EditorTabViewStateOwner } from '../model-lifetime/retention/editor-view-state-cache'
import { useDropChatLinkAnchor } from '../markdown/navigation/useDropChatLinkAnchor'

export function EditorFileLoadingView({
  worktreeId,
  viewStateOwner
}: {
  worktreeId: string
  viewStateOwner: EditorTabViewStateOwner
}): React.JSX.Element {
  const t = useTranslate()
  useDropChatLinkAnchor(viewStateOwner, worktreeId)
  return (
    <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
      {t('auto.components.editor.EditorContent.b2735221f5', 'Loading...')}
    </div>
  )
}
