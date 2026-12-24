import type { Editor, EditorOptions } from '@tiptap/core'
import { mountedEditorView } from './native-chat-mounted-editor-view'

type EditorPropsOption = Pick<Partial<EditorOptions>, 'editorProps'>

export type ComposerEditorPropsTarget = {
  editor: Editor
  options: EditorPropsOption
  appliedEditorProps: EditorOptions['editorProps'] | undefined
}

function shallowEqualRecord(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) {
    return false
  }
  for (const key of leftKeys) {
    if (left[key] !== right[key]) {
      return false
    }
  }
  return true
}

function composerEditorPropsNeedSync(
  applied: EditorOptions['editorProps'] | undefined,
  next: EditorOptions['editorProps'] | undefined
): boolean {
  if (applied === next) {
    return false
  }
  if (!applied || !next) {
    return true
  }
  const appliedAttrs = applied.attributes
  const nextAttrs = next.attributes
  return (
    typeof appliedAttrs === 'function' ||
    typeof nextAttrs === 'function' ||
    !shallowEqualRecord(appliedAttrs, nextAttrs)
  )
}

export function buildDelegatedComposerEditorProps(
  getOptions: () => EditorPropsOption,
  attributes: NonNullable<EditorOptions['editorProps']>['attributes']
): EditorOptions['editorProps'] {
  return {
    attributes,
    handleDOMEvents: {
      mousedown: (view, event) =>
        getOptions().editorProps?.handleDOMEvents?.mousedown?.(view, event) ?? false,
      keydown: (view, event) =>
        getOptions().editorProps?.handleDOMEvents?.keydown?.(view, event) ?? false
    },
    handlePaste: (view, event, slice) =>
      getOptions().editorProps?.handlePaste?.(view, event, slice) ?? false,
    transformPasted: (slice, view, plain) =>
      getOptions().editorProps?.transformPasted?.(slice, view, plain) ?? slice,
    handleDrop: (view, event, slice, moved) =>
      getOptions().editorProps?.handleDrop?.(view, event, slice, moved) ?? false,
    clipboardTextSerializer: (slice, view) =>
      getOptions().editorProps?.clipboardTextSerializer?.(slice, view) ?? ''
  }
}

export function syncComposerEditorPropsInLayout(
  entry: ComposerEditorPropsTarget,
  isDisposed: (editor: Editor) => boolean,
  syncSelectionBeforeOptions: (editor: Editor) => void
): (() => void) | undefined {
  if (
    isDisposed(entry.editor) ||
    !composerEditorPropsNeedSync(entry.appliedEditorProps, entry.options.editorProps)
  ) {
    return undefined
  }
  const applyEditorProps = (): void => {
    if (isDisposed(entry.editor) || entry.editor.isDestroyed) {
      return
    }
    entry.appliedEditorProps = entry.options.editorProps ?? {}
    syncSelectionBeforeOptions(entry.editor)
    entry.editor.setOptions({
      editorProps: buildDelegatedComposerEditorProps(
        () => entry.options,
        entry.options.editorProps?.attributes
      )
    })
  }
  const view = mountedEditorView(entry.editor)
  if (view?.composing) {
    // Defer TipTap's setOptions/updateState until composition ends so Linux IBus/Fcitx5 preedit is not cut (#63011).
    view.dom.addEventListener('compositionend', applyEditorProps, { once: true })
    return () => view.dom.removeEventListener('compositionend', applyEditorProps)
  }
  applyEditorProps()
  return undefined
}
