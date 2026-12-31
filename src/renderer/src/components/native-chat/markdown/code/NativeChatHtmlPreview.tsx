import type React from 'react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import { ExternalLink, Maximize2, Minimize2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { INERT_HTML_FRAME_HEAD } from '@/lib/inert-html-frame-head'
import { useWebviewDragPassthroughActive } from '@/components/browser-pane/host-guest/drag/use-webview-drag-passthrough-active'

export const DEFAULT_HTML_PREVIEW_HEIGHT = 200
const MIN_HTML_PREVIEW_HEIGHT = 120
const MAX_HTML_PREVIEW_HEIGHT = 1200
export const EXPANDED_HTML_PREVIEW_HEIGHT = 560
const KEYBOARD_RESIZE_STEP = 32
const KEYBOARD_RESIZE_LARGE_STEP = 96

const TOOLBAR_ICON_BUTTON_CLASS =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'

function clampHtmlPreviewHeight(height: number): number {
  return Math.min(MAX_HTML_PREVIEW_HEIGHT, Math.max(MIN_HTML_PREVIEW_HEIGHT, Math.round(height)))
}

/** Sanitizes untrusted agent HTML and prepends the strict inert CSP document head. */
function buildInertHtmlPreviewDocument(code: string): string {
  return `${INERT_HTML_FRAME_HEAD}${DOMPurify.sanitize(code, {
    WHOLE_DOCUMENT: true,
    USE_PROFILES: { html: true, svg: true, svgFilters: true }
  })}`
}

async function openInertHtmlInBrowser(code: string): Promise<boolean> {
  const openHtmlPreview = window.api.shell.openHtmlPreview
  if (!openHtmlPreview) {
    return false
  }
  try {
    return await openHtmlPreview(buildInertHtmlPreviewDocument(code))
  } catch {
    return false
  }
}

/** A full HTML page from a chat code block, rendered inert: no scripts, opaque origin, no network. */
export function NativeChatHtmlPreview({
  code,
  height,
  onHeightChange
}: {
  code: string
  height: number
  onHeightChange: (nextHeight: number | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const srcDoc = useMemo(() => buildInertHtmlPreviewDocument(code), [code])
  const dragPassthrough = useWebviewDragPassthroughActive()
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)
  const onHeightChangeRef = useRef(onHeightChange)

  useEffect(() => {
    onHeightChangeRef.current = onHeightChange
  }, [onHeightChange])

  useEffect(() => {
    if (!resizing) {
      return
    }
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'

    const handlePointerMove = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) {
        return
      }
      onHeightChangeRef.current(
        clampHtmlPreviewHeight(drag.startHeight + (event.clientY - drag.startY))
      )
    }

    const stopResize = (event?: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || (event && event.pointerId !== drag.pointerId)) {
        return
      }
      dragRef.current = null
      setResizing(false)
    }

    const handleBlur = (): void => stopResize()

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', stopResize)
    window.addEventListener('pointercancel', stopResize)
    window.addEventListener('blur', handleBlur)

    return () => {
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', stopResize)
      window.removeEventListener('pointercancel', stopResize)
      window.removeEventListener('blur', handleBlur)
    }
  }, [resizing])

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return
      }
      event.preventDefault()
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: height
      }
      setResizing(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        /* fallback window listeners still track the drag */
      }
    },
    [height]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        onHeightChange(clampHtmlPreviewHeight(height + step))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        onHeightChange(clampHtmlPreviewHeight(height - step))
      } else if (event.key === 'Home') {
        event.preventDefault()
        onHeightChange(MIN_HTML_PREVIEW_HEIGHT)
      } else if (event.key === 'End') {
        event.preventDefault()
        onHeightChange(MAX_HTML_PREVIEW_HEIGHT)
      }
    },
    [height, onHeightChange]
  )

  return (
    <div className="border-t border-chat-code-border">
      <iframe
        title={t('components.native-chat.htmlPreview', 'HTML preview')}
        // SECURITY: never add allow-same-origin or allow-scripts; agent-written HTML is untrusted.
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="block w-full border-0 bg-white"
        // Why: pages are authored for a white ground; a dark color-scheme would paint the canvas dark.
        style={{
          height,
          colorScheme: 'light',
          // Prevent the iframe from swallowing pointermove/pointerup during resize or tab drag.
          pointerEvents: resizing || dragPassthrough ? 'none' : undefined
        }}
      />
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={t('components.native-chat.htmlPreviewResize', 'Resize HTML preview')}
        aria-valuemin={MIN_HTML_PREVIEW_HEIGHT}
        aria-valuemax={MAX_HTML_PREVIEW_HEIGHT}
        aria-valuenow={height}
        title={t(
          'components.native-chat.htmlPreviewResizeHint',
          'Drag to resize, double-click to reset'
        )}
        data-native-chat-html-preview-resize-handle=""
        onPointerDown={handlePointerDown}
        onDoubleClick={() => onHeightChange(undefined)}
        onKeyDown={handleKeyDown}
        className={cn(
          'group/resize flex h-3.5 w-full cursor-row-resize touch-none select-none items-center justify-center border-t border-chat-code-border bg-chat-code-surface transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          resizing && 'bg-accent/60'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'h-1 w-8 rounded-full bg-chat-foreground-faint/35 transition-colors group-hover/resize:bg-chat-foreground-faint/70',
            resizing && 'bg-chat-foreground-faint/80'
          )}
        />
      </div>
    </div>
  )
}

export function NativeChatHtmlExpandButton({
  expanded,
  onToggle
}: {
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = expanded
    ? t('components.native-chat.htmlPreviewRestoreHeight', 'Restore preview height')
    : t('components.native-chat.htmlPreviewExpand', 'Expand preview')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={label}
          aria-pressed={expanded}
          data-native-chat-html-preview-expand=""
          className={cn(
            TOOLBAR_ICON_BUTTON_CLASS,
            'aria-pressed:bg-accent aria-pressed:text-accent-foreground'
          )}
        >
          {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function NativeChatHtmlOpenBrowserButton({
  code,
  disabled
}: {
  code: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [opening, setOpening] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const label = t('components.native-chat.htmlPreviewOpenInBrowser', 'Open in browser')

  const handleOpen = useCallback(async () => {
    if (disabled || opening) {
      return
    }
    setOpening(true)
    const opened = await openInertHtmlInBrowser(code)
    if (!opened) {
      toast.error(
        t(
          'components.native-chat.htmlPreviewOpenBrowserFailed',
          "Couldn't open HTML preview in browser."
        )
      )
    }
    if (mountedRef.current) {
      setOpening(false)
    }
  }, [code, disabled, opening, t])

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => void handleOpen()}
          disabled={disabled || opening}
          aria-label={label}
          data-native-chat-html-preview-open-browser=""
          className={TOOLBAR_ICON_BUTTON_CLASS}
        >
          <ExternalLink className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function NativeChatHtmlViewToggle({
  previewing,
  previewAvailable,
  onChange
}: {
  previewing: boolean
  previewAvailable: boolean
  onChange: (previewing: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const unavailableReasonId = useId()
  const describedBy = previewAvailable ? undefined : unavailableReasonId
  return (
    <ToggleGroup
      type="single"
      variant="segmented-pill"
      spacing={0.5}
      value={previewing ? 'preview' : 'code'}
      // Radix clears the value when the pressed item is pressed again; keep one view selected.
      onValueChange={(value) => value && onChange(value === 'preview')}
      aria-label={t('components.native-chat.htmlView', 'HTML view')}
      aria-describedby={describedBy}
    >
      <ToggleGroupItem value="code">
        {t('components.native-chat.htmlViewCode', 'Code')}
      </ToggleGroupItem>
      <ToggleGroupItem value="preview" disabled={!previewAvailable} aria-describedby={describedBy}>
        {t('components.native-chat.htmlViewPreview', 'Preview')}
      </ToggleGroupItem>
      {!previewAvailable ? (
        <span id={unavailableReasonId} className="sr-only">
          {t(
            'components.native-chat.htmlViewPreviewWaiting',
            'Preview is available when this code block finishes.'
          )}
        </span>
      ) : null}
    </ToggleGroup>
  )
}
