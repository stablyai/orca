import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { AgentCliUpdateToastView } from './AgentCliUpdateToast'

const DONE_HIDE_MS = 3000

export function useAgentCliUpdateCardInteraction(
  view: AgentCliUpdateToastView,
  primary: string | null,
  visible: boolean,
  listOpen: boolean,
  onDone: () => void,
  hideList: () => void
) {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const lastFocus = useRef<HTMLElement | null>(null)
  const doneRemaining = useRef(DONE_HIDE_MS)
  useEffect(() => {
    if (view !== 'done' || !visible) {
      doneRemaining.current = DONE_HIDE_MS
      return
    }
    if (listOpen || hover || focus) {
      return
    }
    const start = performance.now()
    const timer = window.setTimeout(onDone, doneRemaining.current)
    return () => {
      window.clearTimeout(timer)
      doneRemaining.current = Math.max(0, doneRemaining.current - (performance.now() - start))
    }
  }, [focus, hover, listOpen, onDone, view, visible])

  useLayoutEffect(() => {
    const previous = lastFocus.current
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      root.current
        ?.querySelector<HTMLButtonElement>(
          view === 'done' ? '[data-cli-list-toggle]' : '[data-cli-close]'
        )
        ?.focus()
    }
  }, [view, primary])

  function onKeyDown(event: KeyboardEvent): void {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      listOpen &&
      event.target instanceof Node &&
      event.currentTarget.contains(event.target) &&
      !document.querySelector('[role="tooltip"]')
    ) {
      event.preventDefault()
      event.stopPropagation()
      hideList()
      root.current?.querySelector<HTMLButtonElement>('[data-cli-list-toggle]')?.focus()
    }
  }
  return {
    onKeyDown,
    reset: () => {
      setHover(false)
      setFocus(false)
      lastFocus.current = null
    },
    surface: {
      ref: root,
      onPointerEnter: () => setHover(true),
      onPointerLeave: () => setHover(false),
      onFocusCapture: (event: React.FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.target)) {
          lastFocus.current = event.target
          setFocus(true)
        }
      },
      onBlurCapture: (event: React.FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocus(false)
        }
      }
    }
  }
}
