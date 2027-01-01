import type { editor } from 'monaco-editor'
import { VimMode } from 'monaco-vim'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

type LineNumberOption = 'number' | 'relativenumber'
type LineNumberState = Record<LineNumberOption, boolean> & { overridesOriginal: boolean }
/** Called with a value to set the option, and without one to read it; `cm` is absent for the global scope. */
type OptionCallback = (
  value: boolean | undefined,
  cm?: { editor: editor.ICodeEditor }
) => boolean | undefined

type VimApi = {
  defineOption: (
    name: string,
    defaultValue: boolean,
    type: 'boolean',
    aliases: string[],
    callback: OptionCallback
  ) => void
}

const states = new WeakMap<editor.ICodeEditor, LineNumberState>()

// `:set` also applies to editors opened later, and switching tabs opens a new one. `number` has no saved setting.
let sessionShowsNumbers: boolean | undefined

function readRelativeSetting(): boolean {
  return useAppStore.getState().settings?.editorVimRelativeLineNumbers ?? false
}

/** The value behind `:set` and `:setglobal`; `:setlocal` skips it. */
function accessGlobalOption(name: LineNumberOption, value: boolean | undefined): boolean {
  if (name === 'number') {
    sessionShowsNumbers = value ?? sessionShowsNumbers
    return sessionShowsNumbers ?? true
  }
  if (value !== undefined) {
    void appStoreActions.updateSettings({ editorVimRelativeLineNumbers: value })
  }
  return readRelativeSetting()
}

// shortcut: `rnu` without `nu` shows the cursor line's number, not Vim's 0; use a custom renderer if asked.
function toLineNumbers({ number, relativenumber }: LineNumberState): editor.LineNumbersType {
  return relativenumber ? 'relative' : number ? 'on' : 'off'
}

function defineLineNumberOption(vim: VimApi, name: LineNumberOption, alias: string): void {
  vim.defineOption(name, false, 'boolean', [alias], (value, cm) => {
    if (!cm) {
      return accessGlobalOption(name, value)
    }
    const state = states.get(cm.editor)
    if (!state || value === undefined) {
      return state?.[name]
    }
    state[name] = value
    state.overridesOriginal = true
    cm.editor.updateOptions({ lineNumbers: toLineNumbers(state) })
    return undefined
  })
}

let defined = false

/** Adds `:set number`, `:set relativenumber` and their short and `no` forms for this editor. */
export function attachVimLineNumbers(codeEditor: editor.ICodeEditor): () => void {
  if (!defined) {
    defined = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: monaco-vim always sets this static API; its published types omit it.
    const { Vim } = VimMode as unknown as { Vim: VimApi }
    defineLineNumberOption(Vim, 'number', 'nu')
    defineLineNumberOption(Vim, 'relativenumber', 'rnu')
  }
  // Monaco ignores an undefined option, and its default is 'on'.
  const original = codeEditor.getRawOptions().lineNumbers ?? 'on'
  let relativeSetting = readRelativeSetting()
  const originalNumber = original !== 'off'
  const originalRelative = original === 'relative'
  const number = sessionShowsNumbers ?? originalNumber
  const relativenumber = relativeSetting || originalRelative
  const state: LineNumberState = {
    number,
    relativenumber,
    overridesOriginal: number !== originalNumber || relativenumber !== originalRelative
  }
  states.set(codeEditor, state)
  // The React wrappers reapply their whole options object when any setting changes.
  const applyIfNeeded = (): void => {
    const wanted = toLineNumbers(state)
    if (state.overridesOriginal && codeEditor.getRawOptions().lineNumbers !== wanted) {
      codeEditor.updateOptions({ lineNumbers: wanted })
    }
  }
  applyIfNeeded()
  const sub = codeEditor.onDidChangeConfiguration(applyIfNeeded)
  const stopWatchingSetting = subscribeAppStoreKeys(['settings'], () => {
    const next = readRelativeSetting()
    // Any other settings change must keep a `:setlocal` choice.
    if (next !== relativeSetting) {
      relativeSetting = next
      state.relativenumber = next
      state.overridesOriginal = true
      applyIfNeeded()
    }
  })
  return () => {
    sub.dispose()
    stopWatchingSetting()
    states.delete(codeEditor)
    if (state.overridesOriginal) {
      codeEditor.updateOptions({ lineNumbers: original })
    }
  }
}
