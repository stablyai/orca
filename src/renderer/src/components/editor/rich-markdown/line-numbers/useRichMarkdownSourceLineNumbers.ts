import { useEffect } from 'react'
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { buildRichMarkdownSourceLines } from './rich-markdown-source-line-map'

const sourceLineNumbersKey = new PluginKey<DecorationSet>('richMarkdownSourceLineNumbers')
const LINE_NUMBER_IDLE_TIMEOUT_MS = 200

function createSourceLineNumbersPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: sourceLineNumbersKey,
    state: {
      init: () => DecorationSet.empty,
      // Edits keep the last numbers on their blocks until the next commit re-reads the source.
      apply: (transaction, decorations) => {
        const next: unknown = transaction.getMeta(sourceLineNumbersKey)
        return next instanceof DecorationSet
          ? next
          : decorations.map(transaction.mapping, transaction.doc)
      }
    },
    props: {
      decorations: (state) => sourceLineNumbersKey.getState(state)
    }
  })
}

/**
 * Draws each block's source line from the committed source, which matches the document after each
 * serialization. Returns whether the setting is on, for the surface's gutter.
 */
export function useRichMarkdownSourceLineNumbers(
  editor: Editor | null,
  content: string,
  lineOffset: number
): boolean {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.markdownSourceLineNumbers === true
  )
  useEffect(() => {
    if (!editor || !enabled || editor.isDestroyed) {
      return
    }
    editor.registerPlugin(createSourceLineNumbersPlugin())
    return () => {
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(sourceLineNumbersKey)
      }
    }
  }, [editor, enabled])

  useEffect(() => {
    if (!editor || !enabled) {
      return
    }
    // Off the commit path: a large document's first read parses every list and quote.
    const handle = window.requestIdleCallback(
      () => {
        if (editor.isDestroyed || !sourceLineNumbersKey.getState(editor.state)) {
          return
        }
        const lines = buildRichMarkdownSourceLines(editor, content, lineOffset)
        if (!lines) {
          return
        }
        const { doc } = editor.state
        const decorations = DecorationSet.create(
          doc,
          lines.map(({ pos, line }) =>
            Decoration.node(pos, pos + doc.nodeAt(pos)!.nodeSize, {
              'data-line-number': String(line)
            })
          )
        )
        editor.view.dispatch(
          editor.state.tr.setMeta(sourceLineNumbersKey, decorations).setMeta('addToHistory', false)
        )
      },
      { timeout: LINE_NUMBER_IDLE_TIMEOUT_MS }
    )
    return () => window.cancelIdleCallback(handle)
  }, [editor, enabled, content, lineOffset])

  return enabled
}
