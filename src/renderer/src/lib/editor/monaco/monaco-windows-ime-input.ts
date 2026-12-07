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

function withTextareaInputDefault<T extends { editContext?: boolean }>(
  options: T | undefined
): T | { editContext: false } {
  // Keep a surface's explicit choice; only the default changes.
  if (options?.editContext !== undefined) {
    return options
  }
  return { ...options, editContext: false }
}

/**
 * Default Monaco to its hidden-textarea input path on Windows.
 *
 * Why: Monaco 0.55 uses the EditContext API whenever Chromium exposes it, and Microsoft
 * Pinyin on Windows draws no candidate window for an EditContext-backed editor; the
 * preedit shows but nothing can be picked (#23360). The textarea path is the one the
 * terminal uses, where the candidate window works. Diff sub-editors and embedded peek
 * editors inherit their parent's options, so these two factories cover every surface.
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
