import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  clampSubagentBesideWidthPx,
  computeSubagentBesideWidthBounds,
  keyboardResizeSubagentBesideWidthPx,
  resizeSubagentBesideWidthPx
} from './subagent-detail-layout'

/** Left-edge drag and keyboard resize separator for the docked subagent detail pane. */
export function NativeChatSubagentResizeHandle({
  paneRef,
  containerWidthPx,
  widthPx,
  onWidthCommit
}: {
  paneRef: React.RefObject<HTMLDivElement | null>
  containerWidthPx: number
  widthPx: number
  onWidthCommit: (widthPx: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => cleanupRef.current?.(), [])

  const bounds = computeSubagentBesideWidthBounds(containerWidthPx)
  const clampedWidthPx = clampSubagentBesideWidthPx(widthPx, containerWidthPx)

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || cleanupRef.current) {
        return
      }
      const pane = paneRef.current
      if (!pane) {
        return
      }
      event.preventDefault()
      const handle = event.currentTarget
      handle.setPointerCapture(event.pointerId)
      const previousCursor = document.body.style.cursor
      document.body.style.cursor = 'col-resize'
      setDragging(true)

      const startX = event.clientX
      const startWidthPx = clampSubagentBesideWidthPx(
        pane.getBoundingClientRect().width || clampedWidthPx,
        containerWidthPx
      )
      let latestWidthPx: number | null = null

      const onMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== event.pointerId) {
          return
        }
        if (moveEvent.buttons === 0) {
          cleanup()
          return
        }
        const nextWidthPx = resizeSubagentBesideWidthPx({
          startWidthPx,
          startClientX: startX,
          currentClientX: moveEvent.clientX,
          containerWidthPx
        })
        latestWidthPx = nextWidthPx
        // Direct style update avoids React re-renders per pixel while dragging.
        pane.style.width = `${nextWidthPx}px`
        handle.setAttribute('aria-valuenow', String(nextWidthPx))
        handle.setAttribute('aria-valuetext', `${nextWidthPx}px`)
      }

      const cleanup = (): void => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', cleanup)
        handle.removeEventListener('pointercancel', cleanup)
        document.body.style.cursor = previousCursor
        cleanupRef.current = null
        setDragging(false)
        if (latestWidthPx !== null) {
          onWidthCommit(latestWidthPx)
        }
      }

      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', cleanup)
      handle.addEventListener('pointercancel', cleanup)
      cleanupRef.current = cleanup
    },
    [clampedWidthPx, containerWidthPx, onWidthCommit, paneRef]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (dragging || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const nextWidthPx = keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: clampedWidthPx,
        key: event.key,
        shiftKey: event.shiftKey,
        containerWidthPx
      })
      if (nextWidthPx === null) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (nextWidthPx !== clampedWidthPx) {
        onWidthCommit(nextWidthPx)
      }
    },
    [clampedWidthPx, containerWidthPx, dragging, onWidthCommit]
  )

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('components.native-chat.subagents.resizePane', 'Resize subagent pane')}
      aria-valuemin={bounds.minWidthPx}
      aria-valuemax={bounds.maxWidthPx}
      aria-valuenow={clampedWidthPx}
      aria-valuetext={`${clampedWidthPx}px`}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className={cn(
        'group absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-ring',
        dragging && 'bg-accent/50'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 left-0 w-px transition-colors group-hover:bg-muted-foreground/50',
          dragging && 'bg-muted-foreground/70'
        )}
      />
    </div>
  )
}
