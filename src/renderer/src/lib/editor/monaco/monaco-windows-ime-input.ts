import type { editor } from 'monaco-editor'

type MonacoEditorFactories = {
  editor: {
    create: (
      domElement: HTMLElement,
      options?: editor.IStandaloneEditorConstructionOptions,
      override?: editor.IEditorOverrideServices
    ) => editor.IStandaloneCodeEditor
    createDiffEditor: (
      domElement: HTMLElement,
      options?: editor.IStandaloneDiffEditorConstructionOptions,
      override?: editor.IEditorOverrideServices
    ) => editor.IStandaloneDiffEditor
  }
}

const installedEditorNamespaces = new WeakSet<object>()

function withTextareaInputDefault<T extends { editContext?: boolean; domReadOnly?: boolean }>(
  options: T | undefined
): T | { editContext: false; domReadOnly: boolean } {
  // Keep a surface's explicit choice; only the default changes.
  if (options?.editContext !== undefined) {
    return options
  }
  // The textarea is marked readonly only when domReadOnly and readOnly are both set. Without
  // it, dictation and app-menu paste treat a read-only editor as writable, report the text
  // as landed while the model rejects it, and skip their clipboard fallback.
  return { ...options, editContext: false, domReadOnly: options?.domReadOnly ?? true }
}

/**
 * Default Monaco to its hidden-textarea input path on Windows.
 *
 * Why: Monaco 0.55 uses the EditContext API whenever Chromium exposes it. Reports of
 * Microsoft Pinyin drawing no candidate window in the editor (#23360) match upstream
 * reports for EditContext-backed editors, where the textarea path is the workaround; the
 * terminal uses a textarea and its candidate window works. This is a workaround, and the
 * native result has not been verified on Windows. Diff sub-editors and embedded peek
 * editors inherit their parent's options, so these two factories cover every surface that
 * does not choose its own input path (combined diffs already pass `editContext: false`).
 */
export function installMonacoWindowsImeInput(
  monaco: MonacoEditorFactories,
  isWindows: boolean
): void {
  const editorNamespace = monaco.editor
  if (!isWindows || installedEditorNamespaces.has(editorNamespace)) {
    return
  }

  const create = editorNamespace.create.bind(editorNamespace)
  const createDiffEditor = editorNamespace.createDiffEditor.bind(editorNamespace)
  editorNamespace.create = (domElement, options, override) =>
    create(domElement, withTextareaInputDefault(options), override)
  editorNamespace.createDiffEditor = (domElement, options, override) =>
    createDiffEditor(domElement, withTextareaInputDefault(options), override)
  installedEditorNamespaces.add(editorNamespace)
}
