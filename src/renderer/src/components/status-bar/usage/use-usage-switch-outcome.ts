import { useLayoutEffect, useRef, type RefObject } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'

type Outcome = EventProps<'usage_machine_switch_outcome'>['outcome']

type MachinePick = {
  body: HTMLElement
  height: number
  mode: StatusBarUsageMode
  /** Pending until the frame after the pick; a close by then is the switch's doing, not the person's. */
  frame: number | null
  /** Answered with no rows; rows after that mean the roster snapped shut and reopened. */
  emptied: boolean
}

const isMenuOpen = (body: HTMLElement): boolean =>
  body.closest('[role="menu"]')?.getAttribute('data-state') === 'open'

/** Null while the picked machine is still answering. */
function readOutcome(pick: MachinePick, mode: StatusBarUsageMode): Outcome | null {
  const { body } = pick
  if (body.ariaBusy === 'true') {
    return pick.mode === mode && body.offsetHeight < pick.height - 1 ? 'collapsed' : null
  }
  if (!body.querySelector('[role="menuitem"]')) {
    pick.emptied = true
    return null
  }
  return pick.emptied ? 'collapsed' : 'retained'
}

/** Returns a function to call as a machine is picked; reports once whether the roster survived until it answered. */
export function useUsageSwitchOutcome(
  bodyRef: RefObject<HTMLElement | null>,
  mode: StatusBarUsageMode
): () => void {
  const current = useRef<MachinePick | null>(null)

  const finish = (outcome: Outcome | null): void => {
    const pick = current.current
    if (!pick || !outcome) {
      return
    }
    if (pick.frame !== null) {
      cancelAnimationFrame(pick.frame)
    }
    current.current = null
    track('usage_machine_switch_outcome', { outcome })
  }

  useLayoutEffect(() => {
    if (current.current?.frame === null) {
      finish(readOutcome(current.current, mode))
    }
  })

  useLayoutEffect(
    () => () => {
      const pick = current.current
      if (!pick) {
        return
      }
      if (isMenuOpen(pick.body)) {
        finish('detached')
      } else if (pick.frame !== null) {
        finish('closed')
      } else if (pick.emptied) {
        finish('retained')
      }
      // The person closed Usage before the machine answered, which says nothing about the switch.
      current.current = null
    },
    []
  )

  return () => {
    const body = bodyRef.current
    if (!body) {
      return
    }
    // A pick replaced by the next one had survived until then.
    finish('retained')
    const pick: MachinePick = {
      body,
      height: body.offsetHeight,
      mode,
      emptied: false,
      frame: requestAnimationFrame(() => {
        pick.frame = null
        finish(isMenuOpen(body) ? readOutcome(pick, mode) : 'closed')
      })
    }
    current.current = pick
  }
}
