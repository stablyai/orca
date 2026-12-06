import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { buildRichMarkdownSourceLines } from './rich-markdown-source-line-map'

const sourceLineNumbersKey = new PluginKey<DecorationSet>('richMarkdownSourceLineNumbers')
const LINE_NUMBER_IDLE_TIMEOUT_MS = 200
// Well past the editor's 300 ms serialization debounce, so the committed source has caught up.
const EDIT_SETTLE_MS = 1000

type LineSource = { content: string; lineOffset: number }

function createSourceLineNumbersPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: sourceLineNumbersKey,
    state: {
      init: () => DecorationSet.empty,
      // Edits keep the last numbers on their blocks until the next build re-reads the source.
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

/** Rebuilds after each commit and once edits settle; undo can restore the source without a commit. */
function trackSourceLineNumbers(
  editor: Editor,
  readSource: () => LineSource
): { schedule: () => void; stop: () => void } {
  let lastEditAt = 0
  let built: { doc: ProseMirrorNode; source: LineSource } | null = null
  let idleHandle: number | null = null
  let settleTimer: number | undefined

  const build = (): void => {
    idleHandle = null
    if (editor.isDestroyed || !sourceLineNumbersKey.getState(editor.state)) {
      return
    }
    const { doc } = editor.state
    const source = readSource()
    if (built?.doc === doc && built.source === source) {
      return
    }
    const lines = buildRichMarkdownSourceLines(editor, source.content, source.lineOffset)
    // The source may trail the latest edits; the settle rebuild decides once it has caught up.
    if (!lines && Date.now() - lastEditAt < EDIT_SETTLE_MS) {
      return
    }
    built = { doc, source }
    // A source that cannot be split into the document's blocks shows no numbers rather than stale ones.
    const decorations = lines
      ? DecorationSet.create(
          doc,
          lines.map(({ pos, line }) =>
            Decoration.node(pos, pos + doc.nodeAt(pos)!.nodeSize, {
              'data-line-number': String(line)
            })
          )
        )
      : DecorationSet.empty
    editor.view.dispatch(
      editor.state.tr.setMeta(sourceLineNumbersKey, decorations).setMeta('addToHistory', false)
    )
  }
  // Off the commit path: a large document's first read parses every list and quote.
  const schedule = (): void => {
    idleHandle ??= window.requestIdleCallback(build, { timeout: LINE_NUMBER_IDLE_TIMEOUT_MS })
  }
  // Fires only for document changes, so the decoration transactions above never re-trigger it.
  const onUpdate = (): void => {
    lastEditAt = Date.now()
    window.clearTimeout(settleTimer)
    settleTimer = window.setTimeout(schedule, EDIT_SETTLE_MS)
  }
  editor.on('update', onUpdate)
  return {
    schedule,
    stop: () => {
      editor.off('update', onUpdate)
      window.clearTimeout(settleTimer)
      if (idleHandle !== null) {
        window.cancelIdleCallback(idleHandle)
      }
    }
  }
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
  const sourceRef = useRef<LineSource>({ content, lineOffset })
  const scheduleRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!editor || !enabled || editor.isDestroyed) {
      return
    }
    editor.registerPlugin(createSourceLineNumbersPlugin())
    const tracker = trackSourceLineNumbers(editor, () => sourceRef.current)
    scheduleRef.current = tracker.schedule
    tracker.schedule()
    return () => {
      tracker.stop()
      scheduleRef.current = null
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(sourceLineNumbersKey)
      }
    }
  }, [editor, enabled])

  useEffect(() => {
    sourceRef.current = { content, lineOffset }
    scheduleRef.current?.()
  }, [content, lineOffset])

  return enabled
}
