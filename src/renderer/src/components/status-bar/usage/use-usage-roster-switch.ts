import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import type { WaitingUsageRow } from './UsageRosterSkeleton'
import type { UsageRowShape } from './usage-row-shape'
import { useUsageSwitchOutcome } from './use-usage-switch-outcome'

const GLIDE = 'height 200ms cubic-bezier(0.4, 0, 0.2, 1)'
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
}

/** Row heights as a machine was picked, keyed by provider. */
type MeasuredRows = {
  machineKey: string
  mode: StatusBarUsageMode
  heights: ReadonlyMap<string, number>
}

/** Holds the roster's height from a machine pick to that machine's answer, then glides to the new one. */
export function useUsageRosterSwitch({
  loading: { isLoading, waiting },
  order,
  mode,
  machineKey
}: {
  loading: UsageRosterLoading
  /** Row keys in drawn order (excluding waiting skeleton rows, which follow). */
  order: readonly string[]
  mode: StatusBarUsageMode
  machineKey: string
}): {
  bodyRef: RefObject<HTMLDivElement | null>
  beforeChange: () => void
  waitingRows: readonly WaitingUsageRow[]
} {
  const bodyRef = useRef<HTMLDivElement>(null)
  const drawn = useRef<{ height: number; mode: StatusBarUsageMode } | null>(null)
  const settledRef = useRef<{ height: number; mode: StatusBarUsageMode } | null>(null)
  const [measured, setMeasured] = useState<MeasuredRows | null>(null)
  const watchOutcome = useUsageSwitchOutcome(bodyRef, mode)
  useLayoutEffect(
    () => () => {
      drawn.current = null
      settledRef.current = null
    },
    []
  )

  useLayoutEffect(() => {
    const body = bodyRef.current
    // Ends a glide still running.
    body?.style.removeProperty('transition')
    if (!body || isLoading) {
      return
    }
    const from = drawn.current?.mode === mode ? drawn.current.height : undefined
    drawn.current = null
    body.style.minHeight = ''
    const to = body.offsetHeight
    settledRef.current = { height: to, mode }
    if (
      from !== undefined &&
      from !== to &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      body.style.height = `${from}px`
      forceLayoutReflow(body)
      body.style.transition = GLIDE
      body.style.height = ''
    }
  }, [isLoading, machineKey, mode, order.length])

  // Why every render: partial answers grow the floor, and settled refreshes can change row height.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) {
      return
    }
    if (isLoading) {
      // Compact and Detailed rows differ in height, so a layout change starts over.
      const floor = drawn.current ?? settledRef.current
      body.style.minHeight = floor?.mode === mode ? `${floor.height}px` : ''
      drawn.current = { height: body.offsetHeight, mode }
    } else if (!body.getAnimations?.().length) {
      settledRef.current = { height: body.offsetHeight, mode }
    }
  })

  // An answer or a layout change since the pick makes its heights wrong.
  if (measured && (measured.mode !== mode || (!isLoading && measured.machineKey !== machineKey))) {
    setMeasured(null)
  }
  const unknownRows = measured ? Array.from(measured.heights.values(), unknownRow) : UNKNOWN_ROWS
  const waitingRows =
    waiting.length > 0
      ? waiting.map((shape) => ({
          key: shape.provider,
          shape,
          height: measured?.heights.get(shape.provider)
        }))
      : order.length > 0
        ? []
        : unknownRows

  const beforeChange = (): void => {
    const body = bodyRef.current
    if (!body) {
      return
    }
    body.closest('[role="menu"]')?.scrollTo({ top: 0 })
    drawn.current = { height: body.offsetHeight, mode }
    const keys = [...order, ...waitingRows.map((row) => row.key)]
    const heights = new Map(
      Array.from(body.children, (row, index) => [
        keys[index] ?? '',
        row instanceof HTMLElement ? row.offsetHeight : 0
      ])
    )
    setMeasured({ machineKey, mode, heights })
    watchOutcome()
  }
  return { bodyRef, beforeChange, waitingRows }
}
