import { useContext, useImperativeHandle, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getModelText } from '@/lib/editor/monaco/monaco-model-file-text'
import { EditableMonacoContext } from './editable-monaco-context'
import { runVimQuit, type VimQuitKind } from './vim-quit'

const loadVim = () => import('./attach-vim')

export function VimStatusBar({
  editor,
  onSave,
  getFileText,
  fileId,
  viewId
}: {
  editor: editor.IStandaloneCodeEditor
  onSave: (content: string) => void | Promise<boolean>
  /** The file text `:w` saves, as Ctrl+S reads it; defaults to the editor model's text. */
  getFileText?: () => string
  /** The open file `:q`, `:wq` and `:x` close; omit where the surface is not a closable tab. */
  fileId?: string
  /** The tab hosting this editor, so a quit closes only this pane's tab. */
  viewId?: string
}): React.JSX.Element | null {
  const registerEditor = useContext(EditableMonacoContext)?.registerEditor
  useImperativeHandle(registerEditor, () => editor, [editor])
  const enabled = useAppStoreKey('settings', (settings) => settings?.editorKeybindings === 'vim')
  const statusRef = useRef<HTMLDivElement>(null)
  const save = useEffectEvent(async (): Promise<boolean> => {
    const model = editor.getModel()
    if (!model) {
      return false
    }
    // Surfaces whose save reports nothing count as saved; the close path still checks dirtiness.
    return (await onSave(getFileText ? getFileText() : getModelText(model))) !== false
  })
  const quit = useEffectEvent((kind: VimQuitKind, force: boolean) =>
    fileId ? runVimQuit({ fileId, viewId }, kind, force, save) : Promise.resolve({ message: null })
  )
  const canQuit = fileId !== undefined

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
          detach = attachVim(
            editor,
            status,
            () => void save(),
            canQuit ? (kind, force) => quit(kind, force) : undefined
          )
        }
      })
      .catch((error) => console.error('Failed to load Vim keybindings', error))
    return () => {
      disposed = true
      detach?.()
    }
  }, [editor, enabled, canQuit])

  return enabled ? (
    <div
      ref={statusRef}
      className="flex h-6 min-h-6 shrink-0 items-center overflow-hidden border-t border-border px-3 font-mono text-xs whitespace-nowrap text-muted-foreground [&>span:first-child]:mr-3 [&_input]:text-foreground [&_input]:outline-none"
    />
  ) : null
}
