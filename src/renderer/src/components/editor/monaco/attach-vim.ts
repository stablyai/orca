import type { editor } from 'monaco-editor'
import { StatusBar, VimMode } from 'monaco-vim'
import { defineVimDisplayLineMotions } from './vim-display-line-motions'
import { attachVimLineNumbers } from './vim-line-numbers'

export function attachVim(
  editor: editor.IStandaloneCodeEditor,
  status: HTMLElement,
  save: () => void
): () => void {
  defineVimDisplayLineMotions(editor)
  // The bundled initializer refocuses the editor on disposal, even from another pane.
  const bar = new StatusBar(status, editor)
  const vim = Object.assign(new VimMode(editor), { save })
  const detachLineNumbers = attachVimLineNumbers(editor)
  const detach = (): void => {
    vim.dispose()
    detachLineNumbers()
    bar.toggleVisibility(false)
    bar.clear()
  }
  let pending = ''
  const showKeys = (keys: string): void => {
    pending = keys
    bar.setKeyBuffer(keys)
  }
  vim.setStatusBar(bar)
  vim.on('vim-keypress', (key: string) =>
    showKeys([':', '/', '?', '<Esc>'].includes(key) ? '' : pending + key)
  )
  vim.on('vim-command-done', () => showKeys(''))
  vim.on('vim-mode-change', bar.setMode.bind(bar))
  bar.toggleVisibility(true)
  try {
    vim.attach()
    return detach
  } catch (error) {
    detach()
    throw error
  }
}
