import type { editor } from 'monaco-editor'
import { StatusBar, VimMode } from 'monaco-vim'
import { normalizeVimInsertEscape } from './vim-insert-escape'

// monaco-vim attaches the CodeMirror Vim API at runtime but doesn't type it.
type VimApi = {
  map: (lhs: string, rhs: string, context?: string) => void
  unmap: (lhs: string, context?: string) => boolean | undefined
}
function isVimApi(value: unknown): value is VimApi {
  return (
    typeof value === 'object' &&
    value !== null &&
    'map' in value &&
    typeof value.map === 'function' &&
    'unmap' in value &&
    typeof value.unmap === 'function'
  )
}

function getVimApi(): VimApi {
  const api: unknown = 'Vim' in VimMode ? VimMode.Vim : undefined
  if (!isVimApi(api)) {
    throw new Error('monaco-vim no longer exposes the Vim mapping API')
  }
  return api
}

// The keymap is module-global, so every editor shares one mapping.
let mappedInsertEscape = ''

export function setVimInsertEscape(value: string | undefined): void {
  const next = normalizeVimInsertEscape(value) ?? ''
  if (next === mappedInsertEscape) {
    return
  }
  const vimApi = getVimApi()
  // Map first so a throwing map leaves the previous binding and its record intact.
  if (next) {
    vimApi.map(next, '<Esc>', 'insert')
  }
  if (mappedInsertEscape) {
    vimApi.unmap(mappedInsertEscape, 'insert')
  }
  mappedInsertEscape = next
}

export function attachVim(
  editor: editor.IStandaloneCodeEditor,
  status: HTMLElement,
  save: () => void
): () => void {
  // The bundled initializer refocuses the editor on disposal, even from another pane.
  const bar = new StatusBar(status, editor)
  const vim = Object.assign(new VimMode(editor), { save })
  const detach = (): void => {
    vim.dispose()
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
