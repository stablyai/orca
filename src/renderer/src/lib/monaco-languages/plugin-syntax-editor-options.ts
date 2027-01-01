import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { markdownModelLanguage } from './register-markdown'

/** Plugin syntaxes paint through semantic tokens, which standalone themes leave off. Monaco
 *  applies this global option from any editor, including diff editors, whose option types omit it. */
export const PLUGIN_SYNTAX_EDITOR_OPTIONS: monaco.editor.IGlobalEditorOptions = {
  'semanticHighlighting.enabled': true
}

// Diff URIs can be opaque, and JSX shares its Monaco language id with JavaScript.
const filePaths = new WeakMap<monaco.editor.ITextModel, string>()

export function syntaxFilePath(model: monaco.editor.ITextModel): string {
  return filePaths.get(model) ?? model.uri.path
}

/**
 * Puts kept models on the editor's language. @monaco-editor/react reuses a kept model without
 * resetting its language and drops a language change that arrives before the editor is ready, so
 * a reopened plugin-highlighted tab would otherwise stay on the plain text it was moved to.
 */
export function applyModelLanguage(
  models: readonly (monaco.editor.ITextModel | null | undefined)[],
  language: string,
  filePath: string
): void {
  const modelLanguage = markdownModelLanguage(language, filePath)
  for (const model of models) {
    if (!model || model.isDisposed()) {
      continue
    }
    filePaths.set(model, filePath)
    if (model.getLanguageId() !== modelLanguage) {
      monaco.editor.setModelLanguage(model, modelLanguage)
    }
  }
}
