// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/react'

import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownKeyHandler } from './rich-markdown-key-handler'
import type { KeyHandlerContext } from './rich-markdown-key-handler-context'

const noop = (): void => {}

function pressEnterInEmptySlashMenuTableCell(): {
  handled: boolean
  cellParagraphs: number
  cursorRow: number
} {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: '<table><tr><th><p>Head</p></th></tr><tr><td><p>/été</p></td></tr></table>'
  })
  try {
    let cellTextEnd = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '/été') {
        cellTextEnd = pos + node.nodeSize
      }
    })
    editor.commands.setTextSelection(cellTextEnd)
    const ctx: KeyHandlerContext = {
      isMac: false,
      editorRef: { current: editor },
      rootRef: { current: root },
      lastCommittedMarkdownRef: { current: '' },
      originalSourceRef: { current: '' },
      baseCanonicalRef: { current: '' },
      reconcileRoundTripRef: { current: () => null },
      onContentChangeRef: { current: noop },
      onSaveRef: { current: noop },
      isEditingLinkRef: { current: false },
      slashMenuRef: { current: { query: 'été', from: 0, to: 0, left: 0, top: 0 } },
      filteredSlashCommandsRef: { current: [] },
      selectedCommandIndexRef: { current: 0 },
      docLinkMenuRef: { current: null },
      filteredDocLinkRowsRef: { current: [] },
      selectedDocLinkIndexRef: { current: 0 },
      handleLocalImagePickRef: { current: noop },
      handleEmojiPickRef: { current: noop },
      typedEmptyOrderedListMarkerRef: { current: false },
      flushPendingSerialization: () => false,
      openSearchRef: { current: noop },
      openAnnotationPopoverRef: { current: () => false },
      setIsEditingLink: noop,
      setLinkBubble: noop,
      setSelectedCommandIndex: noop,
      setSelectedDocLinkIndex: noop,
      setSlashMenu: noop,
      setDocLinkMenu: noop,
      linkBubbleOwnerId: 'test',
      htmlSuperscriptLinkContext: {
        getSnapshot: () => {
          throw new Error('unused')
        },
        subscribe: () => noop,
        update: noop
      }
    }
    const handled = createRichMarkdownKeyHandler(ctx)(
      editor.view,
      new KeyboardEvent('keydown', { key: 'Enter' })
    )
    const { $from } = editor.state.selection
    let cellParagraphs = 0
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tableCell') {
        cellParagraphs += node.childCount
      }
    })
    return { handled, cellParagraphs, cursorRow: $from.index($from.depth - 3) }
  } finally {
    editor.destroy()
    root.remove()
  }
}

describe('createRichMarkdownKeyHandler', () => {
  it('lets table Enter run when the slash menu has no matches', () => {
    expect(pressEnterInEmptySlashMenuTableCell()).toEqual({
      handled: true,
      cellParagraphs: 2,
      cursorRow: 2
    })
  })
})
