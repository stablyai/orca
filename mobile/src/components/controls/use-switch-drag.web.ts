import { useCallback, useLayoutEffect, useRef, useState } from 'react'

type SwitchDragArgs = {
  value: boolean
  disabled: boolean
  travel: number
  onChange: (value: boolean) => void
}

const SLOP_PX = 5

/** Slides the knob with a finger: it crosses at the midpoint, and letting go keeps the side it is on. */
export function useSwitchDrag(args: SwitchDragArgs) {
  const latest = useRef(args)
  useLayoutEffect(() => {
    latest.current = args
  })
  const [dragged, setDragged] = useState<boolean | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const trackRef = useCallback((node: unknown) => {
    stop.current?.()
    stop.current = null
    if (!(node instanceof HTMLElement)) {
      return
    }
    let start: { id: number; x: number; y: number } | null = null
    let side: boolean | null = null
    let swallowClick = false
    const down = (event: PointerEvent) => {
      swallowClick = false
      if (event.isPrimary && !latest.current.disabled) {
        start = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }
    }
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start?.id) {
        return
      }
      const across = event.clientX - start.x
      if (side === null) {
        if (Math.abs(across) < SLOP_PX || Math.abs(across) < Math.abs(event.clientY - start.y)) {
          return
        }
        node.setPointerCapture(event.pointerId)
      }
      const { value, travel } = latest.current
      const next = (value ? travel : 0) + across > travel / 2
      if (next !== side) {
        side = next
        setDragged(next)
      }
    }
    const up = (event: PointerEvent) => {
      if (event.pointerId !== start?.id) {
        return
      }
      start = null
      const landed = side
      side = null
      if (landed === null) {
        return
      }
      setDragged(null)
      swallowClick = true
      const { value, disabled } = latest.current
      if (event.type === 'pointerup' && !disabled && landed !== value) {
        latest.current.onChange(landed)
      }
    }
    // The drag already answered; the click after it would flip the switch back.
    const click = (event: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false
        event.preventDefault()
        event.stopPropagation()
      }
    }
    node.style.touchAction = 'pan-y'
    node.addEventListener('pointerdown', down)
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', up)
    node.addEventListener('pointercancel', up)
    node.addEventListener('click', click, { capture: true })
    stop.current = () => {
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', up)
      node.removeEventListener('click', click, { capture: true })
    }
  }, [])
  return { trackRef, dragged }
}
