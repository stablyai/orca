import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { WaitingUsageRow } from './UsageRosterSkeleton'
import type { UsageRowShape } from './usage-row-shape'
import { useHeldHeight } from './use-held-height'
import { useUsageSwitchOutcome } from './use-usage-switch-outcome'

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
  heights: ReadonlyMap<string, number>
}

/** Holds the roster's size from a machine pick to that machine's answer, then glides to the new height. */
export function useUsageRosterSwitch({
  loading: { isLoading, waiting },
  order,
  machineKey
}: {
  loading: UsageRosterLoading
  /** Providers in drawn order. */
  order: readonly UsageRowShape['provider'][]
  machineKey: string
}): {
  bodyRef: RefObject<HTMLDivElement | null>
  beforeChange: () => void
  waitingRows: readonly WaitingUsageRow[]
} {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<MeasuredRows | null>(null)
  const watchOutcome = useUsageSwitchOutcome(bodyRef)
  const { holdNow } = useHeldHeight(bodyRef, isLoading, `${machineKey}:${order.length}`)

  useLayoutEffect(() => {
    if (!isLoading) {
      bodyRef.current?.style.removeProperty('min-width')
    }
  }, [isLoading, machineKey])

  // An answer since the pick makes its heights wrong.
  if (measured && !isLoading && measured.machineKey !== machineKey) {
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
    body.scrollTo({ top: 0 })
    holdNow()
    // The widest reading sets the popover's width, and it leaves with the old machine.
    body.style.minWidth = `${body.offsetWidth}px`
    const keys = [...order, ...waitingRows.map((row) => row.key)]
    const heights = new Map(
      Array.from(body.children, (row, index) => [
        keys[index] ?? '',
        row instanceof HTMLElement ? row.offsetHeight : 0
      ])
    )
    setMeasured({ machineKey, heights })
    watchOutcome()
  }
  return { bodyRef, beforeChange, waitingRows }
}
