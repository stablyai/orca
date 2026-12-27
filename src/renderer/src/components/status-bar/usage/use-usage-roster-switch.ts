import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import type { WaitingUsageRow } from './UsageRosterSkeleton'
import type { UsageRowShape } from './usage-row-shape'
import { useUsageSwitchOutcome } from './use-usage-switch-outcome'

const GLIDE = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' } as const
const unknownRow = (height: number | undefined, index: number): WaitingUsageRow => ({
  key: `unknown-${index}`,
  shape: null,
  height
})
const UNKNOWN_ROWS = [undefined, undefined, undefined].map(unknownRow)

export type UsageRosterLoading = {
  isLoading: boolean
  /** Agents still waiting; empty when none is known. */
  waiting: readonly UsageRowShape[]
  lastShown: readonly UsageRowShape[]
}

type MeasuredRows = {
  shown: readonly UsageRowShape[]
  mode: StatusBarUsageMode
  /** Providers in drawn order, one height each. */
  order: readonly UsageRowShape['provider'][]
  heights: readonly number[]
}

/** Holds the roster's height from a machine pick to that machine's answer, then glides to the new one. */
export function useUsageRosterSwitch({
  loading: { isLoading, waiting, lastShown },
  order,
  mode,
  machineKey
}: {
  loading: UsageRosterLoading
  /** Providers in drawn order. */
  order: readonly UsageRowShape['provider'][]
  mode: StatusBarUsageMode
  machineKey: string
}): {
  bodyRef: RefObject<HTMLDivElement | null>
  beforeChange: () => void
  waitingRows: readonly WaitingUsageRow[]
} {
  const bodyRef = useRef<HTMLDivElement>(null)
  const drawn = useRef<{ height: number; mode: StatusBarUsageMode } | null>(null)
  const glide = useRef<Animation | null>(null)
  const [measured, setMeasured] = useState<MeasuredRows | null>(null)
  const watchOutcome = useUsageSwitchOutcome(bodyRef, mode)

  useLayoutEffect(() => {
    const body = bodyRef.current
    glide.current?.cancel()
    glide.current = null
    if (!body || isLoading) {
      return
    }
    const from = drawn.current?.height
    drawn.current = null
    body.style.minHeight = ''
    const to = body.offsetHeight
    if (
      from !== undefined &&
      from !== to &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      glide.current = body.animate([{ height: `${from}px` }, { height: `${to}px` }], GLIDE)
    }
  }, [isLoading, machineKey])

  // Why every render: each partial answer can grow the roster, and only the last one may shrink it.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || !isLoading) {
      return
    }
    // Compact and Detailed rows differ in height, so a layout change starts over.
    body.style.minHeight = drawn.current?.mode === mode ? `${drawn.current.height}px` : ''
    drawn.current = { height: body.offsetHeight, mode }
  })

  const beforeChange = (): void => {
    const body = bodyRef.current
    if (!body) {
      return
    }
    body.closest('[role="menu"]')?.scrollTo({ top: 0 })
    drawn.current = { height: body.offsetHeight, mode }
    if (!isLoading) {
      const heights = Array.from(body.children, (row) =>
        row instanceof HTMLElement ? row.offsetHeight : 0
      )
      setMeasured({ shown: lastShown, mode, heights, order })
    }
    watchOutcome()
  }

  // A layout or agent change since the pick makes its heights wrong.
  const held = measured?.shown === lastShown && measured.mode === mode ? measured : null
  const waitingRows =
    waiting.length > 0
      ? waiting.map((shape) => ({
          key: shape.provider,
          shape,
          height: held?.heights[held.order.indexOf(shape.provider)]
        }))
      : order.length > 0
        ? []
        : (held?.heights.map(unknownRow) ?? UNKNOWN_ROWS)
  return { bodyRef, beforeChange, waitingRows }
}
