import { useCallback, useRef } from 'react'
import type { editor, IDisposable } from 'monaco-editor'
import type { DiskMatch } from '@/store/slices/editor/types/pending-editor-reveal'
import { MAX_REVEAL_CONTENT_WAIT_FRAMES, performReveal } from './monaco-reveal'
import { locateDiskMatch } from './monaco-reveal-range'

export type MonacoRevealScheduler = {
  clearTransientRevealHighlight: () => void
  cancelScheduledReveal: () => void
  queueReveal: (
    editorInstance: editor.IStandaloneCodeEditor,
    line: number,
    column: number,
    matchLength: number,
    diskMatch?: DiskMatch,
    onApplied?: () => void,
    canApply?: () => boolean,
    canFocus?: () => boolean
  ) => void
}

// Own both reveal frames and content-wait timers together so cancellation cannot leave a partial reveal.
export function useMonacoRevealScheduler(): MonacoRevealScheduler {
  const revealDecorationRef = useRef<editor.IEditorDecorationsCollection | null>(null)
  const revealHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const revealRafRef = useRef<number | null>(null)
  const revealInnerRafRef = useRef<number | null>(null)
  const userMoveRef = useRef<IDisposable | null>(null)

  const clearTransientRevealHighlight = useCallback(() => {
    if (revealHighlightTimerRef.current !== null) {
      clearTimeout(revealHighlightTimerRef.current)
      revealHighlightTimerRef.current = null
    }
    revealDecorationRef.current?.clear()
    revealDecorationRef.current = null
  }, [])

  const cancelScheduledReveal = useCallback(() => {
    if (revealRafRef.current !== null) {
      cancelAnimationFrame(revealRafRef.current)
      revealRafRef.current = null
    }
    if (revealInnerRafRef.current !== null) {
      cancelAnimationFrame(revealInnerRafRef.current)
      revealInnerRafRef.current = null
    }
    userMoveRef.current?.dispose()
    userMoveRef.current = null
  }, [])

  const queueReveal = useCallback(
    (
      editorInstance: editor.IStandaloneCodeEditor,
      line: number,
      column: number,
      matchLength: number,
      diskMatch?: DiskMatch,
      onApplied?: () => void,
      canApply?: () => boolean,
      canFocus?: () => boolean
    ) => {
      cancelScheduledReveal()
      let waitFrames = 0
      let isEndShown = false
      let hasUserMoved = false

      const schedule = (): void => {
        // Wait two frames for Monaco viewport geometry to settle before scrolling/highlighting.
        revealRafRef.current = requestAnimationFrame(() => {
          revealInnerRafRef.current = requestAnimationFrame(() => {
            revealRafRef.current = null
            revealInnerRafRef.current = null
            if (canApply?.() === false) {
              return
            }
            const model = editorInstance.getModel()
            const isLineMissing = line > 1 && (model?.getLineCount() ?? 0) < line
            const waits =
              isLineMissing && !hasUserMoved && waitFrames < MAX_REVEAL_CONTENT_WAIT_FRAMES
            // Async opens can mount an empty model; wait before the target line is clamped to 1.
            const isLoading = waits && !model?.getValueLength()
            if (isEndShown ? !isLineMissing && !hasUserMoved : !isLoading) {
              const position = { line, column, matchLength }
              const target =
                model && diskMatch
                  ? locateDiskMatch(model.getLinesContent(), position, diskMatch)
                  : position
              performReveal(
                editorInstance,
                target.line,
                target.column,
                target.matchLength,
                clearTransientRevealHighlight,
                revealDecorationRef,
                revealHighlightTimerRef,
                // A line that arrives late must not take the keyboard from another field.
                isEndShown ? () => false : canFocus
              )
            }
            if (waits) {
              if (!isLoading && !isEndShown) {
                isEndShown = true
                const stopFollowing = (): void => {
                  hasUserMoved = true
                }
                const listeners = [
                  // A click on the caret's own place does not move it.
                  editorInstance.onMouseDown(stopFollowing),
                  // Neither does forward Delete. A repeat can be Ctrl still held from the link click.
                  editorInstance.onKeyDown(({ browserEvent }) => {
                    if (!browserEvent.repeat) {
                      stopFollowing()
                    }
                  }),
                  editorInstance.onDidChangeCursorPosition(({ source }) => {
                    if (source === 'keyboard' || source === 'mouse') {
                      stopFollowing()
                    }
                  })
                ]
                userMoveRef.current = {
                  dispose: () => listeners.forEach((listener) => listener.dispose())
                }
              }
              waitFrames += 2
              schedule()
              return
            }
            cancelScheduledReveal()
            onApplied?.()
          })
        })
      }

      schedule()
    },
    [cancelScheduledReveal, clearTransientRevealHighlight]
  )

  return { clearTransientRevealHighlight, cancelScheduledReveal, queueReveal }
}
