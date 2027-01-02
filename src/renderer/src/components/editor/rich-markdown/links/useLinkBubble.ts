import type React from 'react'
import { useCallback, useEffect } from 'react'
import type { Editor } from '@tiptap/react'
import type { EditorEvents } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { resolveMarkdownLinkTarget } from '@/lib/editor/markdown/markdown-internal-links'
import { positionAfterTransactions } from '../document/rich-markdown-changed-ranges'
import { getLinkBubblePosition, type LinkBubbleState } from './RichMarkdownLinkBubble'
import {
  createNewMarkdownLinkBubble,
  getRichMarkdownSelectionLinkBubble,
  removeRichMarkdownSelectedLink
} from './rich-markdown-selected-link-actions'
import {
  findRichMarkdownHoveredLinkElement,
  resolveRichMarkdownHoveredLinkBubble,
  useMarkdownLinkHoverBubble
} from './use-markdown-link-hover-bubble'

function isValidTargetRange(
  editor: Editor,
  targetRange: { from: number; to: number } | undefined
): targetRange is { from: number; to: number } {
  return (
    targetRange !== undefined &&
    targetRange.from >= 0 &&
    targetRange.to <= editor.state.doc.content.size &&
    targetRange.from <= targetRange.to
  )
}

export function applyRichMarkdownLinkSave(
  editor: Editor,
  href: string,
  targetRange?: { from: number; to: number }
): boolean {
  if (!editor.isEditable) {
    return false
  }
  const isExplicitFileLink =
    (/^file:/i.test(href) || isWindowsAbsolutePathLike(href)) &&
    resolveMarkdownLinkTarget(href, '', null)?.kind === 'file'
  const hasRange = isValidTargetRange(editor, targetRange)
  const active = !hasRange && editor.isActive('link')
  if (!href && !hasRange && !active) {
    return editor.commands.focus()
  }
  return editor.commands.command(({ chain, commands, tr }) => {
    const edit = chain()
    if (hasRange) {
      edit.setTextSelection(targetRange)
    } else if (active) {
      edit.extendMarkRange('link')
    }

    if (!href) {
      edit.unsetLink()
    } else if (!hasRange && !active && tr.selection.empty) {
      edit.insertContent({
        type: 'text',
        text: href,
        marks: [{ type: 'link', attrs: { href } }]
      })
    } else if (isExplicitFileLink) {
      edit.setMark('link', { href }).setMeta('preventAutolink', true)
    } else {
      edit.setLink({ href })
    }
    if (!edit.run()) {
      // Dispatching the selection alone would dismiss the bubble on a rejected edit.
      tr.setMeta('preventDispatch', true)
      return false
    }
    return commands.focus()
  })
}

/** Where the words of a link box are now, or null when they are gone or others. */
function sameWordsAfter(
  transactions: readonly [Transaction, ...Transaction[]],
  { from, to }: { from: number; to: number }
): { from: number; to: number } | null {
  const start = positionAfterTransactions(transactions, from, 1)
  const end = Math.max(start, positionAfterTransactions(transactions, to, -1))
  const words = transactions[0].before.textBetween(from, to)
  const isSame = (transactions.at(-1) ?? transactions[0]).doc.textBetween(start, end) === words
  return isSame ? { from: start, to: end } : null
}

function applyRichMarkdownLinkRemove(
  editor: Editor,
  targetRange?: { from: number; to: number }
): void {
  if (!editor.isEditable) {
    return
  }
  if (isValidTargetRange(editor, targetRange)) {
    editor.chain().focus().setTextSelection(targetRange).unsetLink().run()
    return
  }
  editor.chain().focus().extendMarkRange('link').unsetLink().run()
}

// Keep state in the parent so callbacks created during editor initialization can access its setters.
export function useLinkBubble(
  editor: Editor | null,
  rootRef: React.RefObject<HTMLElement | null>,
  linkBubble: LinkBubbleState | null,
  isEditingLink: boolean,
  setLinkBubble: (v: LinkBubbleState | null) => void,
  setIsEditingLink: (v: boolean) => void
): {
  handleLinkSave: (href: string) => void
  handleLinkRemove: () => void
  handleLinkEditCancel: () => void
  toggleLinkFromToolbar: () => void
  cancelHoverBubble: () => void
  onBubblePointerEnter: React.PointerEventHandler<HTMLDivElement>
  onBubblePointerLeave: React.PointerEventHandler<HTMLDivElement>
} {
  const containerElement = editor && !editor.isDestroyed ? editor.view.dom : rootRef.current
  const { cancelHoverBubble, onBubblePointerEnter, onBubblePointerLeave } =
    useMarkdownLinkHoverBubble({
      containerElement,
      isOpen: linkBubble !== null,
      isEditing: isEditingLink,
      findLinkElement: (target) => findRichMarkdownHoveredLinkElement(editor, target),
      resolveLinkBubble: (linkElement, point) =>
        resolveRichMarkdownHoveredLinkBubble(editor, linkElement, point),
      setLinkBubble
    })

  useEffect(() => {
    if (!editor) {
      return
    }
    const dismissStaleBubble = ({
      transaction,
      appendedTransactions
    }: EditorEvents['transaction']): void => {
      if (!transaction.docChanged) {
        return
      }
      cancelHoverBubble()
      // A reload from disk or another view must not take away the address being typed.
      if (linkBubble && isEditingLink && transaction.getMeta('preventUpdate')) {
        const { targetRange, newLinkAt } = linkBubble
        const at = targetRange ?? newLinkAt
        const moved = at && sameWordsAfter([transaction, ...appendedTransactions], at)
        if (moved) {
          setLinkBubble({
            ...linkBubble,
            ...getLinkBubblePosition(editor, rootRef.current, moved.from),
            ...(targetRange ? { targetRange: moved } : { newLinkAt: moved })
          })
          return
        }
      }
      setLinkBubble(null)
      setIsEditingLink(false)
    }
    editor.on('transaction', dismissStaleBubble)
    return () => {
      editor.off('transaction', dismissStaleBubble)
    }
  }, [
    cancelHoverBubble,
    editor,
    isEditingLink,
    linkBubble,
    rootRef,
    setIsEditingLink,
    setLinkBubble
  ])

  const startLinkEdit = useCallback(() => {
    if (!editor) {
      return
    }
    const selectionBubble = getRichMarkdownSelectionLinkBubble(editor, rootRef.current)
    if (selectionBubble && selectionBubble.kind === 'markdown') {
      cancelHoverBubble()
      setLinkBubble(selectionBubble)
      setIsEditingLink(true)
      return
    }
    const pos = getLinkBubblePosition(editor, rootRef.current)
    if (pos) {
      cancelHoverBubble()
      setLinkBubble(createNewMarkdownLinkBubble(editor, pos))
      setIsEditingLink(true)
    }
  }, [cancelHoverBubble, editor, rootRef, setIsEditingLink, setLinkBubble])

  const handleLinkSave = useCallback(
    (href: string) => {
      if (!editor || !applyRichMarkdownLinkSave(editor, href, linkBubble?.targetRange)) {
        return
      }
      cancelHoverBubble()
      setIsEditingLink(false)
      setLinkBubble(null)
    },
    [cancelHoverBubble, editor, linkBubble?.targetRange, setIsEditingLink, setLinkBubble]
  )

  const handleLinkRemove = useCallback(() => {
    if (!editor) {
      return
    }
    applyRichMarkdownLinkRemove(editor, linkBubble?.targetRange)
    cancelHoverBubble()
    setLinkBubble(null)
    setIsEditingLink(false)
  }, [cancelHoverBubble, editor, linkBubble?.targetRange, setIsEditingLink, setLinkBubble])

  const handleLinkEditCancel = useCallback(() => {
    cancelHoverBubble()
    setIsEditingLink(false)
    setLinkBubble(null)
    if (editor && !editor.isDestroyed && editor.view.dom.isConnected) {
      // Focus synchronously before the edit input unmounts so typing immediately lands in the editor.
      editor.view.focus()
    }
  }, [cancelHoverBubble, editor, setIsEditingLink, setLinkBubble])

  const toggleLinkFromToolbar = useCallback(() => {
    if (!editor) {
      return
    }
    if (removeRichMarkdownSelectedLink(editor)) {
      cancelHoverBubble()
      setLinkBubble(null)
    } else {
      startLinkEdit()
    }
  }, [cancelHoverBubble, editor, setLinkBubble, startLinkEdit])

  return {
    handleLinkSave,
    handleLinkRemove,
    handleLinkEditCancel,
    toggleLinkFromToolbar,
    cancelHoverBubble,
    onBubblePointerEnter,
    onBubblePointerLeave
  }
}
