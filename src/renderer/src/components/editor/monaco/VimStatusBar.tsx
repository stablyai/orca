import { useContext, useImperativeHandle, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { EditableMonacoContext } from './editable-monaco-context'

const loadVim = () => import('./attach-vim')

export function VimStatusBar({
  editor,
  onSave
}: {
  editor: editor.IStandaloneCodeEditor
  onSave: (content: string) => void
}): React.JSX.Element | null {
  const registerEditor = useContext(EditableMonacoContext)?.registerEditor
  useImperativeHandle(registerEditor, () => editor, [editor])
  const enabled = useAppStore((s) => s.settings?.editorKeybindings === 'vim')
  const statusRef = useRef<HTMLDivElement>(null)
  const save = useEffectEvent(() => onSave(editor.getValue()))

  useLayoutEffect(() => {
    const status = statusRef.current
    if (!enabled || !status) {
      return
    }
    let disposed = false
    let detach: (() => void) | undefined
    void loadVim()
      .then(({ attachVim }) => {
        if (!disposed && editor.getModel()) {
          detach = attachVim(editor, status, () => save())
        }
      })
      .catch((error) => console.error('Failed to load Vim keybindings', error))
    return () => {
      disposed = true
      detach?.()
    }
  }, [editor, enabled])

  return enabled ? (
    <div
      ref={statusRef}
      className="shrink-0 overflow-hidden border-t border-border px-3 py-1 font-mono text-xs whitespace-nowrap text-muted-foreground empty:hidden [&>span:first-child]:mr-3 [&_input]:text-foreground [&_input]:outline-none"
    />
  ) : null
}
