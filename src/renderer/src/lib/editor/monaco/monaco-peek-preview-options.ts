import type * as Monaco from 'monaco-editor'
import { ReferenceWidget as MonacoReferenceWidget } from 'monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/peek/referencesWidget.js'
import { isTemporaryLanguageNavigationPreview } from './monaco-language-navigation-preview'

type PeekPreviewEditor = Pick<
  Monaco.editor.ICodeEditor,
  'getModel' | 'getRawOptions' | 'onDidChangeModel' | 'onDidDispose' | 'updateOptions'
>

const PEEK_REFERENCES_PREVIEW_OPTIONS: Monaco.editor.IEditorOptions = {
  smoothScrolling: false,
  stickyScroll: { enabled: false },
  wordWrap: 'off'
}

type ReferenceWidgetInstance = {
  editor?: Pick<Monaco.editor.ICodeEditor, 'getRawOptions' | 'onDidChangeConfiguration'>
  _preview?: PeekPreviewEditor
  _fillBody?: (containerElement: HTMLElement) => void
}

type ReferenceWidgetConstructor = {
  prototype: ReferenceWidgetInstance & {
    __orcaPeekPreviewOptionsInstalled?: true
  }
}

export function installMonacoPeekReferencesPreviewOptions(
  referenceWidget: ReferenceWidgetConstructor = MonacoReferenceWidget as unknown as ReferenceWidgetConstructor
): void {
  const prototype = referenceWidget.prototype
  const originalFillBody = prototype._fillBody
  if (prototype.__orcaPeekPreviewOptionsInstalled || typeof originalFillBody !== 'function') {
    return
  }

  prototype._fillBody = function fillBodyWithPeekPreviewOptions(
    this: ReferenceWidgetInstance,
    containerElement: HTMLElement
  ): void {
    originalFillBody.call(this, containerElement)
    const { editor, _preview: preview } = this
    if (!editor || !preview) {
      return
    }
    // Embedded editors inherit full-editor options; the Peek preview needs a stable layout.
    preview.updateOptions(PEEK_REFERENCES_PREVIEW_OPTIONS)
    const syncReadOnly = (): void => {
      const model = preview.getModel()
      const readOnly =
        editor.getRawOptions().readOnly === true ||
        (model !== null && isTemporaryLanguageNavigationPreview(model))
      if (preview.getRawOptions().readOnly !== readOnly) {
        preview.updateOptions({ readOnly })
      }
    }
    const parentChanged = editor.onDidChangeConfiguration(syncReadOnly)
    const modelChanged = preview.onDidChangeModel(syncReadOnly)
    preview.onDidDispose(() => {
      parentChanged.dispose()
      modelChanged.dispose()
    })
    syncReadOnly()
  }

  prototype.__orcaPeekPreviewOptionsInstalled = true
}
