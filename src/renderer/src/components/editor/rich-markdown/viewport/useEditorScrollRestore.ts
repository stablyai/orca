import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Editor, EditorEvents } from '@tiptap/react'
import {
  markdownModePositionCache,
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import { RICH_MARKDOWN_NORMALIZE_META } from '../schema/rich-markdown-normalize'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import {
  applyRichMarkdownModePosition,
  captureRichMarkdownModePosition,
  sharedMarkdownModeKey
} from './rich-markdown-mode-position'

export type EditorScrollRestoreModeSync = {
  markdownSourceLineOffset: number
  hasPendingAnchor: boolean
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
}

export function useEditorScrollRestore(
  scrollContainerRef: RefObject<HTMLDivElement | null>,
  scrollCacheKey: string,
  editor: Editor | null,
  modeSync?: EditorScrollRestoreModeSync
): void {
  const editorRef = useRef(editor)
  const modeSyncRef = useRef(modeSync)
  const handoffPendingRef = useRef(false)
  useLayoutEffect(() => {
    editorRef.current = editor
    modeSyncRef.current = modeSync
  })

  useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container) {
      return
    }

    let throttleTimer: ReturnType<typeof setTimeout> | null = null

    const onScroll = (): void => {
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      throttleTimer = setTimeout(() => {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
        throttleTimer = null
      }, 150)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      // Zero-height StrictMode/early cleanup must not overwrite a valid cached scroll position before content renders.
      if (container.scrollHeight > container.clientHeight || container.scrollTop > 0) {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
      }
      const sharedKey = sharedMarkdownModeKey(scrollCacheKey)
      if (!handoffPendingRef.current && sharedKey !== null && editorRef.current) {
        const captured = captureRichMarkdownModePosition(
          editorRef.current,
          container,
          modeSyncRef.current?.markdownSourceLineOffset
        )
        if (captured) {
          setWithLRU(markdownModePositionCache, sharedKey, { mode: 'rich', ...captured })
        }
      }
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      container.removeEventListener('scroll', onScroll)
    }
  }, [scrollContainerRef, scrollCacheKey])

  useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container) {
      return
    }
    const sharedKey = sharedMarkdownModeKey(scrollCacheKey)
    const handoff = sharedKey ? markdownModePositionCache.get(sharedKey) : undefined
    // The anchor still owns the viewport when Tiptap mounts after the initial null editor.
    if (sharedKey && handoff && modeSyncRef.current?.hasPendingAnchor) {
      if (handoff.mode === 'source') {
        setWithLRU(markdownModePositionCache, sharedKey, { ...handoff, mode: 'rich' })
      }
      return
    }
    if (sharedKey && handoff?.mode === 'source') {
      if (!editor || editor.isDestroyed) {
        return
      }

      handoffPendingRef.current = true
      let initialDoc = editor.state.doc
      let initialSelection = editor.state.selection
      const initialScrollTop = container.scrollTop
      let cancelled = false
      let frameId = 0
      let previousScrollHeight = -1
      let attempts = 0
      const cancelInitialFocus = (): void => {
        editor.off('create', cancelInitialFocus)
        modeSyncRef.current?.cancelAutoFocusRef.current?.()
      }
      const detach = (): void => {
        editor.off('create', cancelInitialFocus)
        editor.off('transaction', onTransaction)
        container.removeEventListener('pointerdown', onUserInput)
        container.removeEventListener('wheel', onUserInput)
        container.removeEventListener('scroll', onUserScroll)
      }
      const cancelPendingHandoff = (retireHandoff: boolean): void => {
        cancelled = true
        window.cancelAnimationFrame(frameId)
        detach()
        handoffPendingRef.current = false
        if (retireHandoff && markdownModePositionCache.get(sharedKey) === handoff) {
          // A selection can arrive before onCreate schedules its start-of-document autofocus.
          if (editor.isInitialized) {
            cancelInitialFocus()
          } else {
            editor.on('create', cancelInitialFocus)
          }
          setWithLRU(markdownModePositionCache, sharedKey, { ...handoff, mode: 'rich' })
        }
      }
      const onTransaction = ({ transaction }: EditorEvents['transaction']): void => {
        if (
          !cancelled &&
          transaction.getMeta(RICH_MARKDOWN_NORMALIZE_META) === 'empty-list-items' &&
          !transaction.selectionSet
        ) {
          initialDoc = transaction.doc
          initialSelection = transaction.selection
          return
        }
        if (!cancelled && (transaction.docChanged || !transaction.selection.eq(initialSelection))) {
          cancelPendingHandoff(true)
        }
      }
      const onUserInput = (): void => cancelPendingHandoff(true)
      const onUserScroll = (): void => {
        if (container.scrollTop !== initialScrollTop) {
          cancelPendingHandoff(true)
        }
      }
      editor.on('transaction', onTransaction)
      container.addEventListener('pointerdown', onUserInput, { passive: true })
      container.addEventListener('wheel', onUserInput, { passive: true })
      container.addEventListener('scroll', onUserScroll, { passive: true })

      const restorePassage = (): void => {
        if (
          cancelled ||
          editor.isDestroyed ||
          markdownModePositionCache.get(sharedKey) !== handoff
        ) {
          cancelPendingHandoff(false)
          return
        }
        // The first metadata-only transaction can append Tiptap's synthetic trailing paragraph.
        const { doc, selection } = editor.state
        const docChanged =
          doc !== initialDoc &&
          (doc.childCount !== initialDoc.childCount + 1 ||
            !getRichMarkdownSerializationDocument(editor).eq(initialDoc))
        if (docChanged || !selection.eq(initialSelection)) {
          cancelPendingHandoff(true)
          return
        }
        attempts += 1
        const { clientHeight, scrollHeight } = container
        const mounting = !editor.isInitialized || clientHeight === 0 || scrollHeight === 0
        const settling = scrollHeight <= clientHeight && previousScrollHeight !== scrollHeight
        if (attempts < 30 && (mounting || settling)) {
          previousScrollHeight = scrollHeight
          frameId = window.requestAnimationFrame(restorePassage)
          return
        }
        if (clientHeight === 0) {
          cancelPendingHandoff(false)
          return
        }
        const sync = modeSyncRef.current
        const { topLine, cursorLine = topLine } = handoff
        detach()
        applyRichMarkdownModePosition({
          editor,
          container,
          topLine,
          cursorLine,
          markdownSourceLineOffset: sync?.markdownSourceLineOffset,
          rootRef: sync?.rootRef ?? scrollContainerRef,
          cancelAutoFocusRef: sync?.cancelAutoFocusRef ?? { current: null }
        })
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
        setWithLRU(markdownModePositionCache, sharedKey, { mode: 'rich', topLine, cursorLine })
        handoffPendingRef.current = false
      }
      frameId = window.requestAnimationFrame(restorePassage)
      return () => cancelPendingHandoff(false)
    }

    const targetScrollTop = scrollTopCache.get(scrollCacheKey)
    if (targetScrollTop === undefined) {
      return
    }

    let frameId = 0
    let attempts = 0

    // Retry while asynchronous Tiptap hydration grows scrollHeight; the initial frame may not reach the cached offset.
    const tryRestore = (): void => {
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      const nextScrollTop = Math.min(targetScrollTop, maxScrollTop)
      container.scrollTop = nextScrollTop

      if (Math.abs(container.scrollTop - targetScrollTop) <= 1 || maxScrollTop >= targetScrollTop) {
        return
      }

      attempts += 1
      if (attempts < 30) {
        frameId = window.requestAnimationFrame(tryRestore)
      }
    }

    tryRestore()
    return () => window.cancelAnimationFrame(frameId)
    // Restart when the editor becomes available or the retry budget could expire before hydration mounts content.
  }, [scrollContainerRef, scrollCacheKey, editor])
}
