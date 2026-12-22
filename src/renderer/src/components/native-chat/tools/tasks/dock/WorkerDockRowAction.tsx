import { useTranslate } from '@/i18n/use-translate'
import { workerDockSpokenTitle, workerDockStateLabel } from './worker-dock-labels'
import { useContext, useEffect, useRef, useState } from 'react'
import { Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import type { WorkerDockRowView } from './WorkerDockRow'
import {
  WorkerDockFeedLossesContext,
  workerDockCanStop,
  type WorkerDockPressGuard
} from './worker-dock-stop-check'

type Press = {
  row: WorkerDockRowView
  action: 'stop' | 'clear' | 'dismiss'
  cancelled: boolean
  activated: boolean
  /** The chat and feed this press started on, and its loss count then. */
  guard: WorkerDockPressGuard
  losses: number
}

/** A press the feed dropped during, or that started on another chat or feed, is cancelled even
 *  after the feed recovers: the row it was aimed at may not be the worker it is now. */
function workerDockPressStillLive(press: Press, guard: WorkerDockPressGuard): boolean {
  return (
    !press.cancelled &&
    !press.activated &&
    press.guard.sessionId === guard.sessionId &&
    press.guard.readLosses === guard.readLosses &&
    press.losses === guard.readLosses()
  )
}

/** A dock row's Stop or Clear, which keeps the pressed intent through a structural update. */
export function WorkerDockRowAction({
  row,
  pending,
  pendingAction,
  onAction
}: {
  row: WorkerDockRowView
  pending: boolean
  /** Authoritative in-flight action kind so late Stop capability cannot flip Dismissing… to Stopping…. */
  pendingAction?: 'stop' | 'dismiss'
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear' | 'dismiss') => void
}) {
  const t = useTranslate()
  // One press per input, each cleared only by its own release: a mouse press, a touch press and a
  // key press can overlap, and none may end, or activate as, another.
  const pointerPresses = useRef(new Map<number, Press & { rect: DOMRect }>())
  // The pointer press whose release produced the click that follows it, so a click activates as
  // the press it came from, not the latest one.
  const releasedPointer = useRef<Press | null>(null)
  const keyPress = useRef<(Press & { key: string }) | null>(null)
  // Each held pointer press's window release listeners, removed by its release or by unmount, so a
  // row that leaves mid-press keeps none.
  const releaseListeners = useRef(new Set<() => void>())
  useEffect(() => {
    const listeners = releaseListeners.current
    return () => {
      for (const stop of listeners) {
        stop()
      }
    }
  }, [])
  const feedGuard = useContext(WorkerDockFeedLossesContext)
  const lastSessionId = useRef(feedGuard.sessionId)
  useEffect(() => {
    if (lastSessionId.current === feedGuard.sessionId) {
      return
    }
    lastSessionId.current = feedGuard.sessionId
    // Cancel in-flight presses on any chat swap so A -> B -> A cannot reactivate a held press.
    for (const press of [
      ...pointerPresses.current.values(),
      releasedPointer.current,
      keyPress.current
    ]) {
      if (press) {
        press.cancelled = true
      }
    }
  }, [feedGuard.sessionId])
  const [focusedAction, setFocusedAction] = useState<'stop' | 'clear' | 'dismiss' | null>(null)
  const failed = row.state === 'failed' || row.state === 'unexpected'
  const owner = row.ownerActionsAvailable !== false && !row.retired
  // Only an action that can run gets a button: a remote worker, a cleared row or a failure with
  // nothing to acknowledge shows none rather than a live-looking control that does nothing.
  const canClear = owner && failed && Boolean(row.settlement)
  // The same rule a Stop is checked against when it is sent.
  const canStop = workerDockCanStop(row)
  // Settling a command its provider cannot report on is clearing the record, not stopping anything.
  const canDismiss = owner && row.dismissible === true && !canClear
  const action = focusedAction ?? (canClear ? 'clear' : canDismiss ? 'dismiss' : 'stop')
  // Keep the submitted pending label/icon stable if stop capability arrives while unfocused.
  const displayAction = pending && pendingAction && action !== 'clear' ? pendingAction : action
  const unavailable =
    (action === 'stop' && !canStop) || (action === 'dismiss' && !canDismiss) || pending
  const startPress = (): Press => ({
    row,
    action,
    cancelled: false,
    activated: false,
    guard: feedGuard,
    losses: feedGuard.readLosses()
  })
  return (
    // Above the row's stretched open button, so a press here never opens the worker. The row shows
    // it on hover or focus.
    <div className="relative z-10 flex shrink-0 items-center">
      {canClear || canDismiss || canStop ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              // The roster clips its edges at narrow widths, so the focus ring is drawn inside.
              variant="ghost-on-accent-inset"
              size="icon-xs"
              data-worker-dock-action={row.id}
              className="size-5 [@media(pointer:coarse)]:size-7"
              aria-label={
                displayAction === 'clear'
                  ? t('components.native-chat.workerDock.clearName', 'Clear {{name}}', {
                      name: row.name
                    })
                  : displayAction === 'dismiss'
                    ? pending
                      ? t(
                          'components.native-chat.workerDock.dismissUnavailable',
                          'Dismiss {{name}} · {{title}} unavailable · {{reason}}',
                          {
                            name: row.name,
                            title: workerDockSpokenTitle(row.kind, row.title),
                            reason: t('components.native-chat.workerDock.dismissing', 'Dismissing…')
                          }
                        )
                      : t(
                          'components.native-chat.workerDock.dismissName',
                          'Dismiss {{name}} · {{title}}',
                          {
                            name: row.name,
                            title: workerDockSpokenTitle(row.kind, row.title)
                          }
                        )
                    : pending
                      ? t(
                          'components.native-chat.workerDock.stopUnavailable',
                          'Stop {{name}} · {{title}} unavailable · {{reason}}',
                          {
                            name: row.name,
                            title: workerDockSpokenTitle(row.kind, row.title),
                            reason: workerDockStateLabel(t, 'stopping')
                          }
                        )
                      : t(
                          'components.native-chat.workerDock.stopName',
                          'Stop {{name}} · {{title}}',
                          {
                            name: row.name,
                            title: workerDockSpokenTitle(row.kind, row.title)
                          }
                        )
              }
              aria-disabled={unavailable}
              onPointerDown={(event) => {
                if (event.button !== 0) {
                  return
                }
                const pointerId = event.pointerId
                const press = {
                  ...startPress(),
                  rect: event.currentTarget.getBoundingClientRect()
                }
                pointerPresses.current.set(pointerId, press)
                const end = (released: PointerEvent) => {
                  if (released.pointerId !== pointerId) {
                    return
                  }
                  stop()
                  if (pointerPresses.current.get(pointerId) === press) {
                    pointerPresses.current.delete(pointerId)
                  }
                  if (released.type !== 'pointerup') {
                    press.cancelled = true
                    return
                  }
                  // This release's click, if any, follows it in the same task and reads the press.
                  releasedPointer.current = press
                  setTimeout(() => {
                    if (releasedPointer.current === press) {
                      releasedPointer.current = null
                    }
                  }, 0)
                }
                const stop = () => {
                  window.removeEventListener('pointerup', end, true)
                  window.removeEventListener('pointercancel', end, true)
                  releaseListeners.current.delete(stop)
                }
                releaseListeners.current.add(stop)
                window.addEventListener('pointerup', end, true)
                window.addEventListener('pointercancel', end, true)
              }}
              onPointerLeave={(event) => {
                // Only a press still held: a touch leaves after its own release.
                const current = pointerPresses.current.get(event.pointerId)
                if (current) {
                  current.cancelled = true
                }
              }}
              onPointerMove={(event) => {
                const current = pointerPresses.current.get(event.pointerId)
                const rect = current?.rect
                if (
                  current &&
                  rect &&
                  event.buttons &&
                  (event.clientX < rect.left ||
                    event.clientX > rect.right ||
                    event.clientY < rect.top ||
                    event.clientY > rect.bottom)
                ) {
                  current.cancelled = true
                }
              }}
              onPointerCancel={(event) => {
                const current = pointerPresses.current.get(event.pointerId)
                if (current) {
                  current.cancelled = true
                }
              }}
              onKeyDown={(event) => {
                if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
                  keyPress.current = { ...startPress(), key: event.key }
                }
              }}
              onKeyUp={(event) => {
                const press = keyPress.current
                // Only the key that started the press ends it.
                if (press?.key === event.key) {
                  setTimeout(() => {
                    if (keyPress.current === press) {
                      keyPress.current = null
                    }
                  }, 0)
                }
              }}
              onBlur={() => {
                // Without focus no held press may activate; each is cleared by its own release.
                for (const press of [...pointerPresses.current.values(), keyPress.current]) {
                  if (press) {
                    press.cancelled = true
                  }
                }
                setFocusedAction(null)
              }}
              onFocus={() => setFocusedAction(action)}
              onClick={(event) => {
                // A keyboard activation clicks with detail 0, a pointer one with its click count
                // right after that pointer's release.
                const captured = event.detail === 0 ? keyPress.current : releasedPointer.current
                if (captured && !workerDockPressStillLive(captured, feedGuard)) {
                  return
                }
                const intendedRow = captured?.row ?? row
                const intendedAction = captured?.action ?? action
                if (
                  intendedAction === 'clear'
                    ? canClear && !pending
                    : intendedAction === 'dismiss'
                      ? canDismiss && !pending
                      : !unavailable
                ) {
                  if (captured) {
                    captured.activated = true
                  }
                  onAction(intendedRow, intendedAction)
                }
              }}
            >
              {displayAction === 'clear' || displayAction === 'dismiss' ? (
                <X className="size-3.5" />
              ) : (
                <Square className="size-3.5 p-[3px]" fill="currentColor" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {pending
              ? displayAction === 'dismiss'
                ? t('components.native-chat.workerDock.dismissing', 'Dismissing…')
                : t('components.native-chat.workerDock.stopping', 'Stopping…')
              : displayAction === 'clear'
                ? t('components.native-chat.workerDock.clear', 'Clear')
                : displayAction === 'dismiss'
                  ? t('components.native-chat.workerDock.dismiss', 'Dismiss')
                  : t('components.native-chat.workerDock.stop', 'Stop')}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}
