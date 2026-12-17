import type { editor } from 'monaco-editor'
import { StatusBar, VimMode } from 'monaco-vim'
import type { VimQuitKind, VimQuitResult } from './vim-quit'

type VimQuit = (kind: VimQuitKind, force: boolean) => Promise<VimQuitResult>
type QuitOwner = { orcaQuit?: (kind: VimQuitKind, force: boolean, input: string) => void }
type VimApi = {
  defineEx: (
    name: string,
    prefix: string,
    run: (cm: QuitOwner, params: { argString?: string; input?: string }) => void
  ) => void
  map: (lhs: string, rhs: string, context?: string) => void
}

let quitCommandsDefined = false

// `Vim` is a runtime static the package typings omit.
function hasVimApi(value: object): value is { Vim: VimApi } {
  const api: unknown = Reflect.get(value, 'Vim')
  return (
    typeof api === 'object' &&
    api !== null &&
    typeof Reflect.get(api, 'defineEx') === 'function' &&
    typeof Reflect.get(api, 'map') === 'function'
  )
}

/** monaco-vim keeps one global command table; each command runs on the adapter that typed it. */
function defineQuitCommands(): void {
  if (quitCommandsDefined) {
    return
  }
  quitCommandsDefined = true
  if (!hasVimApi(VimMode)) {
    console.error('monaco-vim no longer exposes Vim; quit commands are unavailable')
    return
  }
  const vimApi = VimMode.Vim
  const define = (name: string, prefix: string, kind: VimQuitKind): void =>
    vimApi.defineEx(name, prefix, (cm, params) =>
      cm.orcaQuit?.(
        kind,
        params.argString?.trimStart().startsWith('!') === true,
        params.input ?? prefix
      )
    )
  define('quit', 'q', 'quit')
  define('wq', 'wq', 'write-quit')
  define('xit', 'x', 'exit')
  define('exit', 'exi', 'exit')
  vimApi.map('ZZ', ':x', 'normal')
  vimApi.map('ZQ', ':q!', 'normal')
}

export function attachVim(
  editor: editor.IStandaloneCodeEditor,
  status: HTMLElement,
  save: () => void,
  quit?: VimQuit
): () => void {
  defineQuitCommands()
  // The bundled initializer refocuses the editor on disposal, even from another pane.
  const bar = new StatusBar(status, editor)
  const vim = Object.assign(new VimMode(editor), { save })
  let attached = true
  const orcaQuit = (kind: VimQuitKind, force: boolean, input: string): void => {
    // Matches monaco-vim's wording for commands an editor does not support.
    const notCommand = `Not an editor command ":${input}"`
    if (!quit) {
      vim.openNotification(notCommand)
      return
    }
    void quit(kind, force)
      .then((result) => {
        if (result && attached) {
          vim.openNotification(result.message ?? notCommand)
        }
      })
      .catch((error) => console.error('Vim quit command failed', error))
  }
  Object.assign(vim, { orcaQuit })
  const detach = (): void => {
    attached = false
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
