import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** Read-only until the file is read: the editor would compare the text with a file it doesn't know. */
export function UnreadFileSurface({
  unsavedText,
  children
}: {
  unsavedText: string | undefined
  /** Why the file is not read; while it is being read, none. */
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const state = children ?? (
    <div className="flex items-center justify-center h-full py-3 text-muted-foreground text-sm">
      {t('auto.components.editor.EditorContent.b2735221f5', 'Loading...')}
    </div>
  )
  if (unsavedText === undefined) {
    return <>{state}</>
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-editor-surface">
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
