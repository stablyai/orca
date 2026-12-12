import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import type { VimAdapterInstance } from 'monaco-vim'
import { useAppStore } from '@/store/index'

const loadVim = () => import('monaco-vim')

export function VimStatusBar({
  editor,
  onSave
}: {
  editor: editor.IStandaloneCodeEditor
  onSave: (content: string) => void
}): React.JSX.Element | null {
  const enabled = useAppStore((s) => s.settings?.editorKeybindings === 'vim')
  const statusRef = useRef<HTMLDivElement>(null)
  const save = useEffectEvent(() => onSave(editor.getValue()))

  useLayoutEffect(() => {
    const status = statusRef.current
    if (!enabled || !status) {
      return
    }
    let disposed = false
    let vim: VimAdapterInstance | undefined
    const dispose = (): void => {
      disposed = true
      vim?.dispose()
      vim = undefined
    }
    void loadVim()
      .then(({ VimMode, StatusBar }) => {
        if (disposed || !editor.getModel()) {
          return
        }
        // The bundled initializer refocuses the editor on disposal, even from another pane.
        const bar = new StatusBar(status, editor)
        vim = Object.assign(new VimMode(editor), { save: () => save() })
        vim.setStatusBar(bar)
        let pending = ''
        const showKeys = (keys: string): void => {
          pending = keys
          bar.setKeyBuffer(keys)
        }
        vim.on('vim-keypress', (key: string) =>
          showKeys([':', '/', '?', '<Esc>'].includes(key) ? '' : pending + key)
        )
        vim.on('vim-command-done', () => showKeys(''))
        vim.on('vim-mode-change', bar.setMode.bind(bar))
        vim.on('dispose', () => {
          bar.toggleVisibility(false)
          bar.clear()
        })
        bar.toggleVisibility(true)
        vim.attach()
      })
      .catch((error) => {
        dispose()
        console.error('Failed to load Vim keybindings', error)
      })
    return dispose
  }, [editor, enabled])

  return enabled ? (
    <div
      ref={statusRef}
      className="shrink-0 overflow-hidden border-t border-border px-3 py-1 font-mono text-xs whitespace-nowrap text-muted-foreground empty:hidden [&>span:first-child]:mr-3 [&_input]:text-foreground [&_input]:outline-none"
    />
  ) : null
}
