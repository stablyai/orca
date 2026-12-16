import { useContext, useImperativeHandle, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getModelText } from '../model-lifetime/buffer-text/monaco-model-file-text'
import { EditableMonacoContext } from './editable-monaco-context'

const loadVim = () => import('./attach-vim')

export function VimStatusBar({
  editor,
  onSave,
  getFileText
}: {
  editor: editor.IStandaloneCodeEditor
  onSave: (content: string) => void
  /** The file text `:w` saves, as Ctrl+S reads it; defaults to the editor model's text. */
  getFileText?: () => string
}): React.JSX.Element | null {
  const registerEditor = useContext(EditableMonacoContext)?.registerEditor
  useImperativeHandle(registerEditor, () => editor, [editor])
  const enabled = useAppStoreKey('settings', (settings) => settings?.editorKeybindings === 'vim')
  const insertEscape = useAppStoreKey('settings', (settings) => settings?.vimInsertEscape ?? '')
  const statusRef = useRef<HTMLDivElement>(null)
  const save = useEffectEvent(() => {
    const model = editor.getModel()
    if (model) {
      onSave(getFileText ? getFileText() : getModelText(model))
    }
  })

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

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    void loadVim()
      .then(({ setVimInsertEscape }) => setVimInsertEscape(insertEscape))
      .catch((error) => console.error('Failed to apply Vim insert escape', error))
  }, [enabled, insertEscape])

  return enabled ? (
    <div
      ref={statusRef}
      className="shrink-0 overflow-hidden border-t border-border px-3 py-1 font-mono text-xs whitespace-nowrap text-muted-foreground empty:hidden [&>span:first-child]:mr-3 [&_input]:text-foreground [&_input]:outline-none"
    />
  ) : null
}
