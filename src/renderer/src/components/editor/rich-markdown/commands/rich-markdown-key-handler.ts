import type { KeyHandlerContext } from './rich-markdown-key-handler-context'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

import type { Editor } from '@tiptap/react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keyTokenFromInput } from '#shared/keybindings/input-key-identities'
import { useAppStore } from '@/store/index'
import { isMarkdownPreviewFindShortcut } from '../../markdown-preview/search/markdown-preview-search'
import { handleRichMarkdownAddReviewNoteShortcut } from '../review/rich-markdown-annotation-shortcut'

import { handleDocLinkMenuKey, handleSlashMenuKey } from './rich-markdown-menu-keys'

import {
  collapseEmptyListContinuationParagraph,
  commitEmptyOrderedListMarkerAsText,
  convertEmptyNestedOrderedItemToContinuation,
  exitTrailingEmptyOrderedListItem
} from '../lists/rich-markdown-list-continuation'
import { immediatelyBeforeTrailingParagraph } from '../schema/rich-markdown-trailing-paragraph'
import { deleteAdjacentEmptyParagraph } from '../schema/rich-markdown-empty-paragraph-delete'
import { handleRichMarkdownTableBackspace } from '../tables/rich-markdown-table-row-delete'
import { handleRichMarkdownTableEnter } from '../tables/rich-markdown-table-enter'
import { handleRichMarkdownTableTab } from '../tables/rich-markdown-table-tab'
import {
  indentRichMarkdownListItem,
  outdentRichMarkdownListItem
} from '../lists/rich-markdown-list-indent'
import {
  indentRichMarkdownCodeBlock,
  outdentRichMarkdownCodeBlock
} from '../code-blocks/rich-markdown-code-block-indent'
import { handleRichMarkdownCitationKey } from '../citations/rich-markdown-citation-keyboard'
import { getRichMarkdownSelectionLinkBubble } from '../links/rich-markdown-selected-link-actions'
import { handleRichMarkdownLinkShortcut } from '../links/rich-markdown-link-shortcut'
import { handleRichMarkdownSaveShortcut } from './rich-markdown-save-shortcut'
import { flushPendingProseMirrorSelection } from '../review/rich-markdown-selection-flush'
import { handleRichMarkdownPageTitleEnter } from '../schema/rich-markdown-placeholder'

function isComposingMarkdownInput(event: KeyboardEvent, editor: Editor | null): boolean {
  return isImeOwnedKeyboardEvent(event) || editor?.view.composing === true
}

/** Opens the bubble of the link in the selection, for a citation key. */
function openSelectedLinkBubble(ctx: KeyHandlerContext): boolean {
  const ed = ctx.editorRef.current
  const bubble = ed && getRichMarkdownSelectionLinkBubble(ed, ctx.rootRef.current)
  if (!bubble) {
    return false
  }
  ctx.setIsEditingLink(false)
  ctx.setLinkBubble(bubble)
  return true
}

/** Offer the familiar Mod+Shift+X alternative to Tiptap’s Mod+Shift+S. */
function isStrikeShortcut(event: KeyboardEvent, mod: boolean): boolean {
  return (
    mod &&
    event.shiftKey &&
    !event.altKey &&
    keyTokenFromInput(event, getShortcutPlatform()) === 'X'
  )
}

function isMacForwardDelete(ctx: KeyHandlerContext, event: KeyboardEvent): boolean {
  return (
    ctx.isMac &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    keyTokenFromInput(event, 'darwin') === 'D'
  )
}

function handleBackspaceKey(ctx: KeyHandlerContext, event: KeyboardEvent): boolean {
  const ed = ctx.editorRef.current
  return (
    ed !== null &&
    !isComposingMarkdownInput(event, ed) &&
    (convertEmptyNestedOrderedItemToContinuation(ed) ||
      collapseEmptyListContinuationParagraph(ed) ||
      deleteAdjacentEmptyParagraph(ed, 'backward') ||
      handleRichMarkdownTableBackspace(ed))
  )
}

function handleForwardDeleteKey(ctx: KeyHandlerContext, event: KeyboardEvent): boolean {
  const ed = ctx.editorRef.current
  return (
    ed !== null &&
    (immediatelyBeforeTrailingParagraph(ed) ||
      (event.key === 'Delete' && deleteAdjacentEmptyParagraph(ed, 'forward')))
  )
}

function handleEnterKey(
  ctx: KeyHandlerContext,
  event: KeyboardEvent,
  mod: boolean,
  slashMenuOwnsKeys: boolean
): boolean {
  const ed = ctx.editorRef.current
  if (
    ed &&
    !isComposingMarkdownInput(event, ed) &&
    ctx.typedEmptyOrderedListMarkerRef.current &&
    commitEmptyOrderedListMarkerAsText(ed)
  ) {
    ctx.typedEmptyOrderedListMarkerRef.current = false
    return true
  }
  if (ed && !isComposingMarkdownInput(event, ed) && exitTrailingEmptyOrderedListItem(ed)) {
    return true
  }
  // Table Enter must precede unserializable in-cell paragraph insertion; the doc-link menu and a non-empty slash menu keep Enter.
  if (
    ed &&
    !slashMenuOwnsKeys &&
    !ctx.docLinkMenuRef.current &&
    !isComposingMarkdownInput(event, ed) &&
    handleRichMarkdownTableEnter(ed, event, mod)
  ) {
    return true
  }
  return handlePageTitleEnterKey(
    event,
    ed,
    slashMenuOwnsKeys || Boolean(ctx.docLinkMenuRef.current)
  )
}

function handlePageTitleEnterKey(
  event: KeyboardEvent,
  ed: Editor | null,
  blocked: boolean
): boolean {
  return (
    ed !== null &&
    !event.shiftKey &&
    !blocked &&
    !isComposingMarkdownInput(event, ed) &&
    handleRichMarkdownPageTitleEnter(ed)
  )
}

/** Navigates table cells before list/code indentation, because this handler precedes Tiptap’s table shortcuts. */
function handleTabKey(ctx: KeyHandlerContext, event: KeyboardEvent): void {
  const ed = ctx.editorRef.current
  if (!ed) {
    return
  }
  flushPendingProseMirrorSelection(ed)
  if (!isComposingMarkdownInput(event, ed) && handleRichMarkdownTableTab(ed, event.shiftKey)) {
    return
  }
  if (event.shiftKey) {
    if (!outdentRichMarkdownCodeBlock(ed)) {
      outdentRichMarkdownListItem(ed)
    }
  } else if (ed.isActive('codeBlock')) {
    indentRichMarkdownCodeBlock(ed)
  } else {
    indentRichMarkdownListItem(ed)
  }
}

export function createRichMarkdownKeyHandler(
  ctx: KeyHandlerContext
): (_view: unknown, event: KeyboardEvent) => boolean {
  return (_view, event) => {
    if (isImeOwnedKeyboardEvent(event)) {
      return false
    }
    // Save must flush pending text even while the editor's composition state lingers.
    if (handleRichMarkdownSaveShortcut(ctx, event)) {
      return true
    }
    if (isComposingMarkdownInput(event, ctx.editorRef.current)) {
      return false
    }
    const mod = ctx.isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (
      handleRichMarkdownCitationKey({
        editor: ctx.editorRef.current,
        event,
        linkBubbleOwnerId: ctx.linkBubbleOwnerId,
        onOpen: ctx.openSelectedHtmlSuperscriptLink,
        onOpenBubble: () => openSelectedLinkBubble(ctx)
      })
    ) {
      return true
    }
    if (
      isMarkdownPreviewFindShortcut(
        event,
        getShortcutPlatform(),
        useAppStore.getState().keybindings
      )
    ) {
      event.preventDefault()
      ctx.openSearchRef.current()
      return true
    }
    if (handleRichMarkdownAddReviewNoteShortcut(ctx, event)) {
      return true
    }

    if (isStrikeShortcut(event, mod)) {
      event.preventDefault()
      ctx.editorRef.current?.chain().focus().toggleStrike().run()
      return true
    }

    if (
      handleRichMarkdownLinkShortcut({
        editor: ctx.editorRef.current,
        event,
        isEditing: ctx.isEditingLinkRef.current,
        platform: getShortcutPlatform(),
        root: ctx.rootRef.current,
        setEditing: ctx.setIsEditingLink,
        setLinkBubble: ctx.setLinkBubble
      })
    ) {
      return true
    }

    if (event.key === 'Backspace' && handleBackspaceKey(ctx, event)) {
      event.preventDefault()
      return true
    }
    const macForwardDelete = isMacForwardDelete(ctx, event)
    if ((event.key === 'Delete' || macForwardDelete) && handleForwardDeleteKey(ctx, event)) {
      event.preventDefault()
      return true
    }

    // Only a slash menu with matches owns Enter/Tab; an empty one ("No blocks found") passes them to table handling.
    const slashMenuOwnsKeys =
      ctx.slashMenuRef.current !== null && ctx.filteredSlashCommandsRef.current.length > 0
    if (event.key === 'Enter' && handleEnterKey(ctx, event, mod, slashMenuOwnsKeys)) {
      event.preventDefault()
      return true
    }
    if (event.key === 'Tab' && !slashMenuOwnsKeys && !ctx.docLinkMenuRef.current) {
      // Consume Tab even when nothing indents, preventing focus escape.
      event.preventDefault()
      handleTabKey(ctx, event)
      return true
    }

    // Handle document links before the slash menu or their menu becomes unreachable.
    return handleDocLinkMenuKey(ctx, event) ?? handleSlashMenuKey(ctx, event)
  }
}
