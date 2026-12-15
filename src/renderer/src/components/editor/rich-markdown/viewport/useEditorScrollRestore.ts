import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import {
  markdownModePositionCache,
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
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
      let attempts = 0
      const restorePassage = (): void => {
        if (editor.isDestroyed || markdownModePositionCache.get(sharedKey) !== handoff) {
          return
        }
        attempts += 1
        if (
          attempts < 30 &&
          (!editor.isInitialized ||
            !container.clientHeight ||
            container.scrollHeight <= container.clientHeight)
        ) {
          frameId = window.requestAnimationFrame(restorePassage)
          return
        }
        if (!container.clientHeight) {
          handoffPendingRef.current = false
          return
        }
        const sync = modeSyncRef.current
        const { topLine, cursorLine = topLine } = handoff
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
      let frameId = window.requestAnimationFrame(restorePassage)
      return () => {
        window.cancelAnimationFrame(frameId)
        handoffPendingRef.current = false
      }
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
