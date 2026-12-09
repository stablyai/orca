import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { MousePointerClick, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ComputerLivePreviewState,
  ComputerLivePreviewTarget
} from '../../../../../shared/computer/computer-use-runtime-types'

export const COMPUTER_USE_PREVIEW_WIDTH = 320
const HEADER_HEIGHT = 32

export type ComputerUsePreviewPosition = { x: number; y: number }

/** Keeps the panel's header inside the window so it can always be dragged back. */
export function clampComputerUsePreviewPosition(
  position: ComputerUsePreviewPosition
): ComputerUsePreviewPosition {
  return {
    x: Math.min(
      Math.max(0, position.x),
      Math.max(0, window.innerWidth - COMPUTER_USE_PREVIEW_WIDTH)
    ),
    y: Math.min(Math.max(0, position.y), Math.max(0, window.innerHeight - HEADER_HEIGHT))
  }
}

// The panel never takes focus, so typing stays in the composer while it opens, updates or moves.
const keepFocus = (event: { preventDefault: () => void }): void => event.preventDefault()

/** A read-only, draggable picture-in-picture of the window a chat's agent operates. */
export function NativeChatComputerUsePreview(props: {
  /** The host's latest answer for this run; null until the first one arrives. */
  answer: ComputerLivePreviewState | null
  target: ComputerLivePreviewTarget | null
  ended: boolean
  /** A frame request has been outstanding long enough that the shown frame may be behind. */
  late: boolean
  position: ComputerUsePreviewPosition
  onMove: (position: ComputerUsePreviewPosition) => void
  onClose: () => void
  onOpenPermissionSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { answer, ended } = props
  const target = answer && answer.state !== 'idle' ? answer.target : props.target
  const app = target?.appName ?? ''
  const frame = answer?.state === 'live' ? answer.frame : undefined
  const retired = ended || answer?.state === 'idle'
  const live = !retired && frame !== undefined && !props.late
  const unavailable = {
    window_closed: t(
      'components.native-chat.computer-use-preview.window-closed',
      "This window closed or can't be found."
    ),
    window_hidden: t(
      'components.native-chat.computer-use-preview.window-hidden',
      "This window isn't on screen right now."
    ),
    permission_denied: t(
      'components.native-chat.computer-use-preview.permission',
      'Screen Recording is off for Orca Computer Use.'
    ),
    unsupported: t(
      'components.native-chat.computer-use-preview.unsupported',
      "Live preview isn't available on this platform."
    ),
    capture_failed: t(
      'components.native-chat.computer-use-preview.capture-failed',
      "Couldn't capture this window."
    )
  }
  const message = retired
    ? frame
      ? null
      : t('components.native-chat.computer-use-preview.ended', 'Computer use ended.')
    : answer === null
      ? t('components.native-chat.computer-use-preview.connecting', 'Connecting to {{app}}…', {
          app
        })
      : answer.state === 'unavailable'
        ? unavailable[answer.reason]
        : !frame
          ? t('components.native-chat.computer-use-preview.switching', 'Switching to {{app}}…', {
              app
            })
          : props.late
            ? t('components.native-chat.computer-use-preview.waiting', 'Waiting for a new frame…')
            : null
  const busy = !retired && (answer === null || (answer.state === 'live' && !frame))
  const drag = useRef<{ pointerId: number; dx: number; dy: number } | null>(null)

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) {
      return
    }
    keepFocus(event)
    drag.current = {
      pointerId: event.pointerId,
      dx: event.clientX - props.position.x,
      dy: event.clientY - props.position.y
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current?.pointerId === event.pointerId) {
      props.onMove(
        clampComputerUsePreviewPosition({
          x: event.clientX - current.dx,
          y: event.clientY - current.dy
        })
      )
    }
  }
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointerId === event.pointerId) {
      drag.current = null
    }
  }

  return createPortal(
    <div
      role="region"
      aria-label={t(
        'components.native-chat.computer-use-preview.region',
        'Live preview of {{app}}',
        { app }
      )}
      data-computer-use-live-preview={
        retired ? 'ended' : live ? 'live' : (answer?.state ?? 'connecting')
      }
      className="fixed z-40 flex flex-col overflow-hidden rounded-lg border border-floating-border bg-floating-surface text-popover-foreground shadow-floating"
      style={{ left: props.position.x, top: props.position.y, width: COMPUTER_USE_PREVIEW_WIDTH }}
      onMouseDown={keepFocus}
    >
      <div
        className="flex h-8 shrink-0 cursor-grab touch-none items-center gap-2 pr-1 pl-2.5 select-none active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <MousePointerClick aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-xs" title={target?.windowTitle || app}>
          <span className="font-medium text-foreground">{app}</span>
          {target?.windowTitle ? (
            <span className="text-muted-foreground">{` — ${target.windowTitle}`}</span>
          ) : null}
        </p>
        {live || retired ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
            {live ? <span aria-hidden className="size-1.5 rounded-full bg-agent-working" /> : null}
            {live
              ? t('components.native-chat.computer-use-preview.badge-live', 'Live')
              : t('components.native-chat.computer-use-preview.badge-ended', 'Ended')}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('components.native-chat.computer-use-preview.hide', 'Hide live preview')}
          onMouseDown={keepFocus}
          onClick={props.onClose}
        >
          <X />
        </Button>
      </div>
      <div
        className="relative max-h-[60vh] min-h-24 w-full bg-media-canvas"
        style={{ aspectRatio: frame ? `${frame.width} / ${frame.height}` : '4 / 3' }}
      >
        {frame ? (
          <img
            src={frame.src}
            alt=""
            draggable={false}
            className={cn(
              'pointer-events-none absolute inset-0 size-full object-contain select-none',
              retired && 'opacity-40 grayscale',
              props.late && 'opacity-60'
            )}
          />
        ) : null}
        {message ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground">
            {busy ? <LoadingSpinner className="size-4" /> : null}
            <p>{message}</p>
            {answer?.state === 'unavailable' && answer.reason === 'permission_denied' ? (
              <Button
                variant="outline"
                size="xs"
                onMouseDown={keepFocus}
                onClick={props.onOpenPermissionSettings}
              >
                {t(
                  'components.native-chat.computer-use-preview.open-settings',
                  'Open Computer Use settings'
                )}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  )
}
