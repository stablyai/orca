import { useEffect, useRef, useState, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import { movesHighlight } from './use-picker-highlight'

/** A place in the list the rail scrolls to: a group, or an agent that is one row. */
export type AgentModelJump = {
  key: string
  label: string
  /** An agent's logo, or the faces of the first bots. */
  icon: TuiAgent | readonly AgentPickerChoice[]
  isRow?: boolean
}

/** The rail, its gap to the list and the window edge's padding. */
const RAIL_ROOM_PX = 54
const OUT_PX = 20
// Lower than OUT_PX, so a list resting near the line doesn't flicker the rail.
const IN_PX = 4
/** Long enough to cross back from the rail to the list. */
const LEAVE_MS = 250

/** Where the list scrolls to for this jump; a row stops under its group's heading, which sticks. */
function jumpTop(list: HTMLElement, { key, isRow }: AgentModelJump): number {
  const target = list.querySelector<HTMLElement>(`[data-jump="${CSS.escape(key)}"]`)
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

/** How far the list scrolls before each place counts as the one in view. */
function jumpStarts(list: HTMLElement, jumps: readonly AgentModelJump[]): number[] {
  const end = list.scrollHeight - list.clientHeight
  const tops = jumps.map((jump) => jumpTop(list, jump))
  const reachable = tops.findLastIndex((top) => top <= end)
  const from = tops[reachable] ?? 0
  const beyond = jumps.length - 1 - reachable
  // The last places can't scroll to the top, so they share the scroll that is left.
  return tops.map((top, index) =>
    index <= reachable ? top : from + ((end - from) * (index - reachable)) / beyond
  )
}

/** Shows the rail once the list is scrolled, and marks the place in view. */
export function useAgentModelRail({
  list,
  root,
  jumps,
  side
}: {
  list: RefObject<HTMLDivElement | null>
  root: RefObject<HTMLDivElement | null>
  jumps: readonly AgentModelJump[]
  side: 'left' | 'right'
}) {
  const [out, setOut] = useState(false)
  const [used, setUsed] = useState(false)
  const [active, setActive] = useState<string>()
  const starts = useRef<readonly number[]>([])
  const held = useRef(false)
  const jumpedTo = useRef<string>(undefined)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Runs on every scroll frame, so the places come from what `measure` kept.
  const sync = useLatestHandler(() => {
    const scrollTop = list.current?.scrollTop ?? 0
    const box = root.current?.getBoundingClientRect()
    const room = box ? (side === 'left' ? box.left : window.innerWidth - box.right) : 0
    const next =
      jumps.length > 1 &&
      room >= RAIL_ROOM_PX &&
      (held.current || scrollTop > (out ? IN_PX : OUT_PX))
    const inView = starts.current.findLastIndex((start) => scrollTop >= start - 6)
    setOut(next)
    if (next) {
      setUsed(true)
      setActive(jumpedTo.current ?? jumps[Math.max(0, inView)]?.key)
    }
  })
  const measure = useLatestHandler(() => {
    if (list.current) {
      starts.current = jumpStarts(list.current, jumps)
      sync()
    }
  })

  useEffect(() => {
    // A search takes the rail away without the pointer leaving it.
    if (jumps.length < 2) {
      clearTimeout(leaving.current)
      held.current = false
      jumpedTo.current = undefined
    }
    measure()
  }, [jumps, side, measure])
  useEffect(() => {
    const scroller = list.current
    const picker = root.current
    if (!scroller || !picker) {
      return
    }
    const release = (event: Event): void => {
      // A press on a row picks it; only one on the scrollbar scrolls.
      if (event.type !== 'pointerdown' || event.target === scroller) {
        jumpedTo.current = undefined
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (movesHighlight(event)) {
        jumpedTo.current = undefined
      }
    }
    let resizing = 0
    const onResize = (): void => {
      cancelAnimationFrame(resizing)
      // The menu follows its button only after the window's own event.
      resizing = requestAnimationFrame(sync)
    }
    // Groups that load, open or fold move the places without a scroll.
    const resized = new ResizeObserver(measure)
    resized.observe(scroller)
    if (scroller.firstElementChild) {
      resized.observe(scroller.firstElementChild)
    }
    scroller.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', onResize)
    picker.addEventListener('keydown', onKeyDown, true)
    scroller.addEventListener('wheel', release, { passive: true })
    scroller.addEventListener('touchmove', release, { passive: true })
    scroller.addEventListener('pointerdown', release)
    return () => {
      resized.disconnect()
      scroller.removeEventListener('scroll', sync)
      window.removeEventListener('resize', onResize)
      cancelAnimationFrame(resizing)
      picker.removeEventListener('keydown', onKeyDown, true)
      scroller.removeEventListener('wheel', release)
      scroller.removeEventListener('touchmove', release)
      scroller.removeEventListener('pointerdown', release)
      clearTimeout(leaving.current)
    }
  }, [list, root, sync, measure])

  return {
    out,
    /** Whether it has come out yet; until then it costs an opening menu nothing. */
    used,
    active,
    jump: (jump: AgentModelJump, highlighted: string | undefined): void => {
      const scroller = list.current
      if (!scroller) {
        return
      }
      jumpedTo.current = jump.key
      setActive(jump.key)
      let top = jumpTop(scroller, jump)
      // A picked model can sit far below its heading in an expanded list.
      const picked = scroller.querySelector<HTMLElement>('[cmdk-item][data-current="true"]')
      if (picked && picked.dataset.jump === highlighted) {
        const bottom =
          picked.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
        top = Math.max(top, scroller.scrollTop + bottom)
      }
      scroller.scrollTo({
        top,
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
