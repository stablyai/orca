import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

/** A place in the list the rail scrolls to: a group, or an agent that is one row. */
export type AgentModelJump = {
  key: string
  label: string
  icon: TuiAgent | Exclude<ReactNode, string>
  isRow?: boolean
}

/** The rail, its gap to the list and the window edge's padding. */
const RAIL_ROOM_PX = 50
const OUT_PX = 20
// Lower than OUT_PX, so a list resting near the line doesn't flicker the rail.
const IN_PX = 4
/** Long enough to cross back from the rail to the list. */
const LEAVE_MS = 250

const jumpTarget = (list: HTMLElement, key: string): HTMLElement | null =>
  list.querySelector<HTMLElement>(`[data-jump="${CSS.escape(key)}"]`)

/** Where the list scrolls to for this jump; a row stops under its group's heading, which sticks. */
function jumpTop(list: HTMLElement, { key, isRow }: AgentModelJump): number {
  const target = jumpTarget(list, key)
  if (!target) {
    return 0
  }
  const heading = isRow ? target.closest('[role="group"][data-jump]')?.firstElementChild : null
  return (
    target.getBoundingClientRect().top -
    list.getBoundingClientRect().top +
    list.scrollTop -
    (heading instanceof HTMLElement ? heading.offsetHeight : 0)
  )
}

function jumpInView(list: HTMLElement, jumps: readonly AgentModelJump[]): string | undefined {
  const end = list.scrollHeight - list.clientHeight
  const tops = jumps.map((jump) => jumpTop(list, jump))
  const reachable = tops.findLastIndex((top) => top <= end)
  const from = tops[reachable] ?? 0
  const beyond = jumps.length - 1 - reachable
  // The last places can't scroll to the top, so they share the scroll that is left.
  const starts = tops.map((top, index) =>
    index <= reachable ? top : from + ((end - from) * (index - reachable)) / beyond
  )
  return jumps[
    Math.max(
      0,
      starts.findLastIndex((start) => list.scrollTop >= start - 6)
    )
  ]?.key
}

/** Shows the rail once the list is scrolled, and marks the place in view. */
export function useAgentModelRail({
  list,
  root,
  jumps,
  enabled
}: {
  list: RefObject<HTMLDivElement | null>
  root: RefObject<HTMLDivElement | null>
  jumps: readonly AgentModelJump[]
  enabled: boolean
}) {
  const [out, setOut] = useState(false)
  const [active, setActive] = useState<string>()
  const [cardSide, setCardSide] = useState<'left' | 'right'>('right')
  const [fits, setFits] = useState({ left: false, right: false })
  const side: 'left' | 'right' = cardSide === 'left' ? 'right' : 'left'
  const held = useRef(false)
  const jumpedTo = useRef<string>(undefined)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)

  const sync = useLatestHandler(() => {
    const scroller = list.current
    const box = root.current?.getBoundingClientRect()
    if (!scroller || !box) {
      return
    }
    const left = box.left >= RAIL_ROOM_PX
    const right = window.innerWidth - box.right >= RAIL_ROOM_PX
    setFits((was) => (was.left === left && was.right === right ? was : { left, right }))
    setOut(enabled && (held.current || scroller.scrollTop > (out ? IN_PX : OUT_PX)))
    setActive(jumpedTo.current ?? jumpInView(scroller, jumps))
  })

  useEffect(() => {
    const scroller = list.current
    if (!scroller || !enabled) {
      return
    }
    const release = (event: Event): void => {
      // A press on a row picks it; only one on the scrollbar scrolls.
      if (event.type !== 'pointerdown' || event.target === scroller) {
        jumpedTo.current = undefined
      }
    }
    // Groups that load, open or fold move the places without a scroll.
    const resized = new ResizeObserver(sync)
    resized.observe(scroller)
    if (scroller.firstElementChild) {
      resized.observe(scroller.firstElementChild)
    }
    scroller.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    for (const type of ['wheel', 'touchmove', 'pointerdown'] as const) {
      scroller.addEventListener(type, release, { passive: true })
    }
    return () => {
      resized.disconnect()
      scroller.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      for (const type of ['wheel', 'touchmove', 'pointerdown'] as const) {
        scroller.removeEventListener(type, release)
      }
      clearTimeout(leaving.current)
      held.current = false
      jumpedTo.current = undefined
      setOut(false)
    }
  }, [enabled, list, sync])

  return {
    out: enabled && out && fits[side],
    active,
    side,
    /** Where the setup card landed, which the rail stays clear of. */
    setCardSide,
    /** Call when keys move through the list, so the marked place follows it again. */
    release: () => {
      jumpedTo.current = undefined
    },
    jump: (jump: AgentModelJump): void => {
      const scroller = list.current
      if (!scroller) {
        return
      }
      jumpedTo.current = jump.key
      setActive(jump.key)
      scroller.scrollTo({
        top: jumpTop(scroller, jump),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      })
    },
    /** Keeps the rail out while the pointer is on it, though a jump reaches the top. */
    hold: (): void => {
      clearTimeout(leaving.current)
      held.current = true
    },
    letGo: (): void => {
      clearTimeout(leaving.current)
      leaving.current = setTimeout(() => {
        held.current = false
        sync()
      }, LEAVE_MS)
    }
  }
}
