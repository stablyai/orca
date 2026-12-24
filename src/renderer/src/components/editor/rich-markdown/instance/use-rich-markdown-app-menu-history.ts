import { useEffect } from 'react'
import { registerAppMenuEditorCommandProvider } from '@/components/editor/commands/app-menu-editor-commands'

type RichMarkdownHistoryEditor = {
  isDestroyed: boolean
  view: { hasFocus: () => boolean }
  chain: () => {
    undo: () => { run: () => boolean }
    redo: () => { run: () => boolean }
  }
}

export function claimRichMarkdownAppMenuHistory(
  editor: RichMarkdownHistoryEditor,
  command: 'undo' | 'redo'
): boolean {
  if (editor.isDestroyed || !editor.view.hasFocus()) {
    return false
  }
  const chain = editor.chain()
  if (command === 'undo') {
    chain.undo().run()
  } else {
    chain.redo().run()
  }
  return true
}

export function useRichMarkdownAppMenuHistory(editor: RichMarkdownHistoryEditor | null): void {
  useEffect(() => {
    if (!editor) {
      return
    }
    return registerAppMenuEditorCommandProvider((command) => {
      if (command !== 'undo' && command !== 'redo') {
        return false
      }
      return claimRichMarkdownAppMenuHistory(editor, command)
    })
  }, [editor])
}
