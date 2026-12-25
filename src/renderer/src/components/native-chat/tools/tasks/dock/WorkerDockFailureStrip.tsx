import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { WorkerDockAttempt, WorkerDockFailure } from './use-worker-dock-owner-actions'

/** Carries focus from a failure line that leaves with it to the next line of the same attempt.
 *  `park` moves focus to the dock toggle and, given the attempt a pressed Retry continues, holds
 *  it for that attempt's next line; `claim` is true only for that attempt, and only if focus has stayed exactly
 *  there since; `release` ends the handoff, for an attempt that finished with no next line. */
export type WorkerDockFailureFocusHandoff = {
  park: (toggle: HTMLElement | null | undefined, attempt?: WorkerDockAttempt) => void
  claim: (attempt: WorkerDockAttempt | undefined) => boolean
  release: () => void
}

/** A handoff that lives as long as its owner, for the owner to pass to each line it mounts. */
export function useWorkerDockFailureFocusHandoff(): WorkerDockFailureFocusHandoff {
  const parked = useRef<{
    at: HTMLElement | null
    attempt: WorkerDockAttempt
    stop: () => void
  } | null>(null)
  const [handoff] = useState<WorkerDockFailureFocusHandoff>(() => {
    const release = () => {
      parked.current?.stop()
      parked.current = null
    }
    return {
      park: (toggle, attempt) => {
        release()
        toggle?.focus()
        // A line with no attempt to continue (dismissed, or one no Retry made) hands focus to no
        // later line: another dispatch's failure must not take it.
        if (!attempt) {
          return
        }
        // Any later focus move, even one that comes back, means the user took focus over.
        document.addEventListener('focusin', release, true)
        parked.current = {
          at: toggle ?? null,
          attempt,
          stop: () => document.removeEventListener('focusin', release, true)
        }
      },
      claim: (attempt) => {
        const current = parked.current
        // Another attempt's line leaves the handoff in place for the parked attempt's own.
        if (!current || !attempt || current.attempt !== attempt) {
          return false
        }
        const held = current.at
          ? document.activeElement === current.at
          : document.activeElement === document.body
        release()
        return held
      },
      release
    }
  })
  // Passive cleanup runs after every layout cleanup of the same teardown, so this also drops a
  // claim a line parked while it unmounted with its owner.
  useEffect(() => handoff.release, [handoff])
  return handoff
}

/** The line under the dock for an owner action that failed, with its Retry when one applies.
 *  Mount one per failure (key it), so a line that loses its Retry is replaced, not edited. */
export function WorkerDockFailureStrip({
  failure,
  onDismiss,
  focusHandoff
}: {
  failure: WorkerDockFailure
  onDismiss: () => void
  /** Carries focus from a line that left with it to the next line. */
  focusHandoff?: WorkerDockFailureFocusHandoff
}) {
  const t = useTranslate()
  const root = useRef<HTMLDivElement>(null)
  // The attempt this line hands focus on to when it leaves: set only by its own Retry, which
  // continues that attempt. A line that leaves any other way (dismissed, a final line, replaced
  // by another attempt's) moves focus to the toggle with no claim left for a later line.
  const continues = useRef<WorkerDockAttempt | undefined>(undefined)
  // StrictMode replays mount layout effects on the same instance; remember the focused button so
  // the replay restores it without arming a handoff claim on real Dismiss or unmount.
  const replayFocus = useRef<{ target: HTMLElement; parkedAt: HTMLElement | null } | null>(null)
  // Claimed on mount and again whenever the line takes another attempt's failure, so an attempt
  // whose next line reuses this one still gets its focus back.
  useLayoutEffect(() => {
    continues.current = undefined
    const line = root.current
    if (line && focusHandoff?.claim(failure.attempt)) {
      line.querySelector<HTMLElement>('button')?.focus()
    }
  }, [focusHandoff, failure.attempt])
  // Layout timing: the unmount cleanup runs while the line is still in the document, so it can
  // see that focus is inside and park it before the page would get it.
  useLayoutEffect(() => {
    const line = root.current
    const restore = replayFocus.current
    replayFocus.current = null
    if (
      restore &&
      line?.contains(restore.target) &&
      (restore.parkedAt
        ? document.activeElement === restore.parkedAt
        : document.activeElement === document.body)
    ) {
      restore.target.focus()
    }
    return () => {
      if (focusHandoff && line?.contains(document.activeElement)) {
        const toggle = line.parentElement?.querySelector<HTMLElement>(
          '[data-native-chat-background-tasks] button[aria-expanded]'
        )
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
        focusHandoff.park(toggle, continues.current)
        if (active && !continues.current) {
          replayFocus.current = { target: active, parkedAt: toggle ?? null }
        }
      }
    }
  }, [focusHandoff])
  return (
    <div ref={root} role="alert" className="px-4 py-1 text-xs text-muted-foreground">
      {/* Space before the buttons, so a focused button's ring clears the message. */}
      <span className="mr-1.5">{failure.message}</span>
      {failure.retry ? (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            continues.current = failure.attempt
            failure.retry?.()
          }}
        >
          {t('components.native-chat.workerDock.retry', 'Retry')}
        </Button>
      ) : null}
      <Button variant="ghost" size="xs" onClick={onDismiss}>
        {t('components.native-chat.workerDock.dismiss', 'Dismiss')}
      </Button>
    </div>
  )
}
