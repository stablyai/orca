import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import type { WaitingUsageRow } from './UsageRosterSkeleton'
import type { UsageRowShape } from './usage-row-shape'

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

/** Reports whether the roster survived the switch in place, one frame after the pick. */
function trackSwitchOutcome(body: HTMLElement, heightBefore: number): void {
  requestAnimationFrame(() => {
    const open = body.closest('[role="menu"]')?.getAttribute('data-state') === 'open'
    // Only a waiting roster must hold its height; an answered one may be shorter.
    const collapsed = body.ariaBusy === 'true' && body.offsetHeight < heightBefore - 1
    track('usage_machine_switch_outcome', {
      outcome: !body.isConnected
        ? 'detached'
        : !open
          ? 'closed'
          : collapsed
            ? 'collapsed'
            : 'retained'
    })
  })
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
  minHeight: number | undefined
} {
  const bodyRef = useRef<HTMLDivElement>(null)
  const heightBefore = useRef<number | null>(null)
  const glide = useRef<Animation | null>(null)
  const [measured, setMeasured] = useState<MeasuredRows | null>(null)

  useLayoutEffect(() => {
    const body = bodyRef.current
    glide.current?.cancel()
    glide.current = null
    if (!body) {
      return
    }
    const from = heightBefore.current
    const to = body.offsetHeight
    heightBefore.current = isLoading ? to : null
    if (
      !isLoading &&
      from !== null &&
      from !== to &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      glide.current = body.animate([{ height: `${from}px` }, { height: `${to}px` }], GLIDE)
    }
  }, [isLoading, machineKey])

  const beforeChange = (): void => {
    const body = bodyRef.current
    if (!body) {
      return
    }
    body.closest('[role="menu"]')?.scrollTo({ top: 0 })
    heightBefore.current = body.offsetHeight
    if (!isLoading) {
      const heights = Array.from(body.children, (row) =>
        row instanceof HTMLElement ? row.offsetHeight : 0
      )
      setMeasured({ shown: lastShown, mode, heights, order })
    }
    trackSwitchOutcome(body, body.offsetHeight)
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
  return {
    bodyRef,
    beforeChange,
    waitingRows,
    minHeight: isLoading ? held?.heights.reduce((sum, height) => sum + height, 0) : undefined
  }
}
