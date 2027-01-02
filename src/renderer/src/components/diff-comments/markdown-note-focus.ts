import { useContext, useEffectEvent, useLayoutEffect, useState, type RefObject } from 'react'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import {
  hasUnsentReviewText,
  isSendingReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import {
  diffCommentEditKey,
  diffCommentOwnerKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { useAppStore } from '@/store'
import { EditorAutoFocusOwnerContext } from '../editor/commands/editor-command-owner-context'
import { EDITOR_PARK_SCOPE_ATTR } from './active-diff-comment-drafts'

type Edit = { key: string; start: number; end: number }
const editsByView = new BoundedMap<string, Edit>({ maxEntries: 50 })
const boxes = new WeakMap<
  HTMLTextAreaElement,
  { key: string; getSavedBody: () => string; leaving: boolean }
>()

// Monaco's cards have their own React roots. A handoff belongs to one mounted document.
const handoffs = new WeakMap<Element, { edit: Edit; stop: AbortController }>()

export function markdownNoteOwnsFocus(root: HTMLElement | null): boolean {
  if (!root) {
    return false
  }
  const target = handoffs.get(root)
  const focused = document.activeElement
  return (
    !!target &&
    (!target.stop.signal.aborted ||
      (focused instanceof HTMLTextAreaElement &&
        root.contains(focused) &&
        boxes.get(focused)?.key === target.edit.key))
  )
}

// A whole Markdown view saves its own caret. Don't also restore it in another view of this note.
export function trackMarkdownEditBox(
  box: HTMLTextAreaElement,
  key: string,
  getSavedBody: () => string
): () => boolean {
  const edit = { key, getSavedBody, leaving: false }
  boxes.set(box, edit)
  return () => edit.leaving
}

function hasEdit(key: string): boolean {
  return hasUnsentReviewText(key) && !isSendingReviewText(key)
}

/** The card has a layout now, including a source zone that started off screen. */
export function focusReturningNote(box: HTMLTextAreaElement, key: string): void {
  const root = box.closest('.rich-markdown-editor-shell, [data-editor-monaco-surface]')
  if (!root) {
    return
  }
  const target = handoffs.get(root)
  if (!target || target.edit.key !== key || target.stop.signal.aborted || !hasEdit(key)) {
    return
  }
  box.focus({ preventScroll: true })
  if (document.activeElement !== box) {
    return
  }
  target.stop.abort()
  box.setSelectionRange(target.edit.start, target.edit.end)
  if (root.classList.contains('rich-markdown-editor-shell')) {
    box.scrollIntoView({ block: 'nearest' })
  }
}

export function useMarkdownNoteFocus(
  rootRef: RefObject<HTMLElement | null>,
  viewKey: string,
  owner: DiffCommentOwner | null,
  comments: readonly DiffComment[],
  openRail?: (open: boolean) => void
) {
  const active = useContext(EditorAutoFocusOwnerContext)
  const ownerKey = owner && diffCommentOwnerKey(owner)
  const [scrollTo, setScrollTo] = useState<string | null>(null)

  // Decide once on mount, after the previous tab's field leaves. Scrolling never starts a return.
  const resume = useEffectEvent((root: HTMLElement, pane: string, edit: Edit) => {
    const focused = document.activeElement
    if (!active || !hasEdit(edit.key) || (focused instanceof HTMLElement && takesTyping(focused))) {
      return
    }
    const {
      pendingEditorReveal: reveal,
      pendingEditorFocusRequest: request,
      scrollToDiffCommentId
    } = useAppStore.getState()
    if (
      (reveal && (!reveal.viewStateId || reveal.viewStateId === pane)) ||
      (request && request.viewStateId === pane && request.expiresAt > Date.now()) ||
      (scrollToDiffCommentId && comments.some((c) => c.id === scrollToDiffCommentId))
    ) {
      return
    }
    const note = comments.find((c) => diffCommentEditKey(owner, c.id) === edit.key)
    if (!note) {
      return
    }
    const stop = new AbortController()
    handoffs.set(root, { edit, stop })
    const cancel = (event: Event) => {
      // A typing key can arrive before Monaco lays out the zone. Only navigation yields focus.
      if (event instanceof KeyboardEvent && event.key !== 'Tab' && event.key !== 'Escape') {
        return
      }
      stop.abort()
      setScrollTo(null)
    }
    for (const type of ['wheel', 'keydown', 'pointerdown', 'focusin']) {
      document.addEventListener(type, cancel, { capture: true, passive: true, signal: stop.signal })
    }
    if (openRail) {
      openRail(true)
    } else {
      setScrollTo(note.id)
    }
  })

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root || !ownerKey) {
      return
    }
    // The pane stays the same when switching between source and rich, unlike their scroll keys.
    const pane =
      root.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)?.getAttribute(EDITOR_PARK_SCOPE_ATTR) ?? viewKey
    const scope = `${ownerKey}\0${pane}`
    const edit = editsByView.get(scope)
    if (edit) {
      editsByView.delete(scope)
      resume(root, pane, edit)
    }
    // Clicking another tab can blur the box before the view is removed.
    let last: HTMLTextAreaElement | null = null
    const remember = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && takesTyping(target)) {
        last = target instanceof HTMLTextAreaElement ? target : null
      }
    }
    root.addEventListener('focusin', remember)
    return () => {
      root.removeEventListener('focusin', remember)
      const pending = handoffs.get(root)
      handoffs.delete(root)
      // A second mount can replace the first before its card was laid out.
      if (pending && !pending.stop.signal.aborted) {
        pending.stop.abort()
        editsByView.set(scope, pending.edit)
      }
      if (!last?.isConnected) {
        return
      }
      const box = boxes.get(last)
      if (box && hasEdit(box.key)) {
        box.leaving = true
        if (last.value.trim() !== box.getSavedBody().trim()) {
          editsByView.set(scope, {
            key: box.key,
            start: last.selectionStart,
            end: last.selectionEnd
          })
        }
      }
    }
  }, [ownerKey, rootRef, viewKey])
  useLayoutEffect(() => {
    if (!active && rootRef.current) {
      handoffs.get(rootRef.current)?.stop.abort()
    }
  }, [active, rootRef])
  return { scrollTo: active && ownerKey ? scrollTo : null, scrolled: () => setScrollTo(null) }
}
