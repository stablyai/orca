import type * as Monaco from 'monaco-editor'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'

// Without domReadOnly the textarea looks writable in a read-only editor, so dictation into it is lost.
const TEXTAREA_INPUT_DEFAULTS = { editContext: false, domReadOnly: true }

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
    create(domElement, { ...TEXTAREA_INPUT_DEFAULTS, ...options }, override)
  monaco.editor.createDiffEditor = (domElement, options, override) =>
    createDiffEditor(domElement, { ...TEXTAREA_INPUT_DEFAULTS, ...options }, override)
}
