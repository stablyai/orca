import type * as Monaco from 'monaco-editor'
import { ReferenceWidget as MonacoReferenceWidget } from 'monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/peek/referencesWidget.js'

type PeekPreviewEditor = Pick<Monaco.editor.ICodeEditor, 'updateOptions'>

const PEEK_REFERENCES_PREVIEW_OPTIONS: Monaco.editor.IEditorOptions = {
  smoothScrolling: false,
  stickyScroll: { enabled: false },
  wordWrap: 'off'
}

type PeekFrameStyles = Record<
  | 'arrowColor'
  | 'frameColor'
  | 'headerBackgroundColor'
  | 'primaryHeadingColor'
  | 'secondaryHeadingColor',
  string
>

// Monaco writes these inline, so CSS can't reach them. The arrow sits outside the widget's own scope.
const PEEK_FRAME_STYLES: PeekFrameStyles = {
  arrowColor: 'var(--code-editor-border, var(--border))',
  frameColor: 'var(--border)',
  headerBackgroundColor: 'var(--peek-chrome)',
  primaryHeadingColor: 'var(--foreground)',
  secondaryHeadingColor: 'var(--muted-foreground)'
}

type ReferenceWidgetInstance = {
  _preview?: PeekPreviewEditor
  container?: HTMLElement | null
  style?: (styles: PeekFrameStyles) => void
  _applyTheme?: (theme: { type: string }) => void
  _fillBody?: (containerElement: HTMLElement) => void
  _revealReference?: (...args: unknown[]) => Promise<unknown>
}

type ReferenceWidgetConstructor = {
  prototype: ReferenceWidgetInstance & {
    __orcaPeekPreviewOptionsInstalled?: true
  }
}

function applyPeekReferencesPreviewOptions(editor: PeekPreviewEditor | undefined): void {
  // Embedded editors inherit full-editor options; transient Peek readers need no wrap/scroll widgets.
  editor?.updateOptions(PEEK_REFERENCES_PREVIEW_OPTIONS)
}

export function installMonacoPeekReferencesPreviewOptions(
  referenceWidget: ReferenceWidgetConstructor = MonacoReferenceWidget as unknown as ReferenceWidgetConstructor
): void {
  const prototype = referenceWidget.prototype
  if (prototype.__orcaPeekPreviewOptionsInstalled) {
    return
  }

  const originalApplyTheme = prototype._applyTheme
  const originalFillBody = prototype._fillBody
  const originalRevealReference = prototype._revealReference
  // Private Monaco members can disappear on upgrade; keep defaults if patching is unsupported.
  if (typeof originalFillBody !== 'function' || typeof originalRevealReference !== 'function') {
    return
  }

  prototype._fillBody = function fillBodyWithPeekPreviewOptions(
    this: ReferenceWidgetInstance,
    containerElement: HTMLElement
  ): void {
    // Why: a separate editor theme's tokens reach only surfaces with this class.
    this.container?.classList.add('code-editor-colors')
    originalFillBody.call(this, containerElement)
    applyPeekReferencesPreviewOptions(this._preview)
  }

  prototype._revealReference = async function revealReferenceWithPeekPreviewOptions(
    this: ReferenceWidgetInstance,
    ...args: unknown[]
  ): Promise<unknown> {
    applyPeekReferencesPreviewOptions(this._preview)
    try {
      return await originalRevealReference.apply(this, args)
    } finally {
      applyPeekReferencesPreviewOptions(this._preview)
    }
  }

  if (typeof originalApplyTheme === 'function') {
    prototype._applyTheme = function applyThemeWithOrcaPeekFrame(
      this: ReferenceWidgetInstance,
      theme: { type: string }
    ): void {
      originalApplyTheme.call(this, theme)
      if (theme.type === 'light' || theme.type === 'dark') {
        this.style?.(PEEK_FRAME_STYLES)
      }
    }
  }

  prototype.__orcaPeekPreviewOptionsInstalled = true
}
