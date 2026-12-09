import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { MousePointerClick, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ComputerLivePreviewTarget } from '../../../../../shared/computer/computer-live-preview-types'
import type { ComputerUseLivePreviewView } from './computer-use-live-preview-view'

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

type PreviewMessage = { text: string; busy: boolean; permission: boolean }

function previewMessage(
  view: ComputerUseLivePreviewView,
  ended: boolean,
  appName: string,
  t: Translate
): PreviewMessage | null {
  const plain = (text: string): PreviewMessage => ({ text, busy: false, permission: false })
  if (ended || view.status === 'idle') {
    return view.frame
      ? null
      : plain(t('components.native-chat.computer-use-preview.ended', 'Computer use ended.'))
  }
  switch (view.status) {
    case 'live':
      return view.waiting
        ? plain(
            t('components.native-chat.computer-use-preview.waiting', 'Waiting for a new frame…')
          )
        : null
    case 'connecting':
      return {
        text: appName
          ? t('components.native-chat.computer-use-preview.connecting', 'Connecting to {{app}}…', {
              app: appName
            })
          : t('components.native-chat.computer-use-preview.connecting-unnamed', 'Connecting…'),
        busy: true,
        permission: false
      }
    case 'switching':
      return {
        text: t('components.native-chat.computer-use-preview.switching', 'Switching to {{app}}…', {
          app: appName
        }),
        busy: true,
        permission: false
      }
    case 'failed':
      return plain(
        t('components.native-chat.computer-use-preview.failed', "Couldn't reach Computer Use.")
      )
    case 'unavailable':
      switch (view.reason) {
        case 'window_closed':
          return plain(
            t(
              'components.native-chat.computer-use-preview.window-closed',
              "This window closed or can't be found."
            )
          )
        case 'window_hidden':
          return plain(
            t(
              'components.native-chat.computer-use-preview.window-hidden',
              "This window isn't on screen right now."
            )
          )
        case 'permission_denied':
          return {
            text: t(
              'components.native-chat.computer-use-preview.permission',
              'Screen Recording is off for Orca Computer Use.'
            ),
            busy: false,
            permission: true
          }
        case 'screen_locked':
          return plain(
            t('components.native-chat.computer-use-preview.locked', 'The screen is locked.')
          )
        case 'unsupported':
          return plain(
            t(
              'components.native-chat.computer-use-preview.unsupported',
              "Live preview isn't available on this platform."
            )
          )
        case 'capture_failed':
        case null:
          return plain(
            t(
              'components.native-chat.computer-use-preview.capture-failed',
              "Couldn't capture this window."
            )
          )
      }
  }
}

/** A read-only, draggable picture-in-picture of the window a chat's agent operates. */
export function NativeChatComputerUsePreview(props: {
  view: ComputerUseLivePreviewView
  /** The turn's target, named in the header until the first answer arrives. */
  fallbackTarget: ComputerLivePreviewTarget | null
  ended: boolean
  position: ComputerUsePreviewPosition
  onMove: (position: ComputerUsePreviewPosition) => void
  onClose: () => void
  onOpenPermissionSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { view, ended } = props
  const target = view.target ?? props.fallbackTarget
  const appName = target?.appName ?? ''
  const message = previewMessage(view, ended, appName, t)
  const retired = ended || view.status === 'idle'
  const live = !retired && view.status === 'live' && !view.waiting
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
    if (!current || current.pointerId !== event.pointerId) {
      return
    }
    props.onMove(
      clampComputerUsePreviewPosition({
        x: event.clientX - current.dx,
        y: event.clientY - current.dy
      })
    )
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
        { app: appName }
      )}
      data-computer-use-live-preview={retired ? 'ended' : view.status}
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
        <p className="min-w-0 flex-1 truncate text-xs" title={target?.windowTitle || appName}>
          <span className="font-medium text-foreground">{appName}</span>
          {target?.windowTitle ? (
            <span className="text-muted-foreground">{` — ${target.windowTitle}`}</span>
          ) : null}
        </p>
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
          {live ? <span aria-hidden className="size-1.5 rounded-full bg-agent-working" /> : null}
          {retired
            ? t('components.native-chat.computer-use-preview.badge-ended', 'Ended')
            : live
              ? t('components.native-chat.computer-use-preview.badge-live', 'Live')
              : t('components.native-chat.computer-use-preview.badge-paused', 'Not live')}
        </span>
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
        style={{
          aspectRatio: view.frame ? `${view.frame.width} / ${view.frame.height}` : '4 / 3'
        }}
      >
        {view.frame ? (
          <img
            src={view.frame.src}
            alt=""
            draggable={false}
            className={cn(
              'pointer-events-none absolute inset-0 size-full object-contain select-none',
              retired && 'opacity-40 grayscale',
              !retired && view.waiting && 'opacity-60'
            )}
          />
        ) : null}
        {message ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground">
            {message.busy ? <LoadingSpinner className="size-4" /> : null}
            <p>{message.text}</p>
            {message.permission ? (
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
