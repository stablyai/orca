import type * as Monaco from 'monaco-editor'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { CODE_EDITOR_KEYBOARD_PROXY_ATTRIBUTE } from '@/lib/text-input/focus/editable-target'

// Without domReadOnly the textarea looks writable in a read-only editor, so dictation into it is lost.
const TEXTAREA_INPUT_DEFAULTS = { editContext: false, domReadOnly: true }

function withTextareaInput<Options extends Monaco.editor.IEditorOptions>(
  domElement: HTMLElement,
  options?: Options
) {
  // An editor that chose its own input mode keeps it, and keeps its text-field shortcuts and paste.
  if (options?.editContext !== undefined) {
    return options
  }
  domElement.setAttribute(CODE_EDITOR_KEYBOARD_PROXY_ATTRIBUTE, '')
  return { ...TEXTAREA_INPUT_DEFAULTS, ...options }
}

/** Mitigation: Microsoft Pinyin draws no candidate window for Chromium's EditContext on Windows. */
export function installMonacoWindowsImeInput(
  monaco: { editor: Pick<typeof Monaco.editor, 'create' | 'createDiffEditor'> },
  isWindows = isWindowsUserAgent()
): void {
  if (!isWindows) {
    return
  }
  const { create, createDiffEditor } = monaco.editor
  monaco.editor.create = (domElement, options, override) =>
    create(domElement, withTextareaInput(domElement, options), override)
  monaco.editor.createDiffEditor = (domElement, options, override) =>
    createDiffEditor(domElement, withTextareaInput(domElement, options), override)
}
