import { useRef, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { useDropHeldMarkdownAnchor } from '../markdown/navigation/useDropHeldMarkdownAnchor'
import { usePendingMarkdownAnchor } from '../markdown/navigation/usePendingMarkdownAnchor'

/** Read-only until the file is read: the editor would compare the text with a file it doesn't know. */
export function UnreadFileSurface({
  unsavedText,
  worktreeId = '',
  viewStateOwner,
  children
}: {
  unsavedText: string | undefined
  worktreeId?: string
  /** The edit tab this stands in for. */
  viewStateOwner?: EditorTabViewStateOwner
  /** Why the file is not read; while it is being read, none. */
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const armedAnchor = usePendingMarkdownAnchor(
    viewStateOwner?.fileId ?? '',
    viewStateOwner?.tabId ?? '',
    worktreeId
  )
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  // A click, key or scroll here, Retry included, drops a chat link's heading; links inside the editor keep theirs.
  useDropHeldMarkdownAnchor(armedAnchor?.fromChat ? armedAnchor : null, surfaceRef)
  const state = children ?? (
    <div className="flex items-center justify-center h-full py-3 text-muted-foreground text-sm">
      {t('auto.components.editor.EditorContent.b2735221f5', 'Loading...')}
    </div>
  )
  if (unsavedText === undefined) {
    return (
      <div ref={surfaceRef} className="contents">
        {state}
      </div>
    )
  }
  return (
    <div ref={surfaceRef} className="flex h-full min-h-0 flex-col bg-editor-surface">
      <div className="max-h-3/5 shrink-0 overflow-y-auto scrollbar-editor border-b border-border">
        {state}
      </div>
      <div className="shrink-0 px-4 pt-3 text-xs text-muted-foreground">
        {t('auto.components.Terminal.21295c6b8c', 'Unsaved Changes')}
      </div>
      <pre className="min-h-0 flex-1 overflow-auto scrollbar-editor px-4 py-2 font-mono text-xs text-foreground select-text">
        {unsavedText}
      </pre>
    </div>
  )
}
