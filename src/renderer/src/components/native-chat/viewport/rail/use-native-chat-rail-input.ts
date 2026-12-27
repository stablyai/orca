import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isNativeChatPromptTarget } from '@/lib/text-input/focus/editable-target'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { railWheelSteps } from './native-chat-rail-wheel'

/** Long enough that a pointer aiming for the scrollbar beside the ticks passes without opening them. */
const RAIL_OPEN_DELAY_MS = 350

export function railKeyStep(key: string, index: number, count: number): number | null {
  if (key === 'ArrowDown') {
    return index + 1
  }
  if (key === 'ArrowUp') {
    return index - 1
  }
  if (key === 'Home') {
    return 0
  }
  return key === 'End' ? count - 1 : null
}

type WheelStart = { index: number; preview: (next: number) => void }

export function useNativeChatRailInput({
  railRef,
  marksRef,
  canHover,
  previewId,
  ticks,
  open,
  index,
  count,
  pageSize,
  move,
  onHoverOpen
}: {
  railRef: React.RefObject<HTMLDivElement | null>
  marksRef: React.RefObject<HTMLDivElement | null>
  canHover: boolean
  previewId: string | null
  ticks: readonly (NativeChatRailItem | undefined)[]
  open: boolean
  index: number | null | undefined
  count: number
  pageSize: number
  move: (index: number) => void
  onHoverOpen: (item: NativeChatRailItem, slot: number) => void
}): {
  browse: (event: React.WheelEvent, startAt?: WheelStart) => void
  resetWheel: () => void
  stepTo: (index: number) => void
  cancelHover: () => void
  hoverTick: (id: string, pressed: boolean) => void
} {
  const hover = useRef({ id: '', timer: 0 })
  const wheel = useRef({ position: 0, direction: 0, timer: 0 })
  useLayoutEffect(() => {
    const input = wheel.current
    return () => window.clearTimeout(input.timer)
  }, [])

  const cancelHover = (): void => {
    window.clearTimeout(hover.current.timer)
    hover.current.id = ''
  }

  const openHovered = useLatestHandler((): void => {
    const slot = ticks.findIndex((tick) => tick?.id === hover.current.id)
    const item = ticks[slot]
    cancelHover()
    // A move before the opening renders can queue this tick again.
    if (item && item.id !== previewId) {
      onHoverOpen(item, slot)
    }
  })

  const hoverTick = (id: string, pressed: boolean): void => {
    if (!pressed && hover.current.id === id) {
      return
    }
    cancelHover()
    if (!pressed) {
      hover.current.id = id
      hover.current.timer = window.setTimeout(openHovered, RAIL_OPEN_DELAY_MS)
    }
  }

  // Cancel a pending preview when the rail hides, search opens or hover is turned off.
  useLayoutEffect(() => {
    const pending = hover.current
    return () => {
      window.clearTimeout(pending.timer)
      pending.id = ''
    }
  }, [canHover])

  const resetWheel = (): void => {
    window.clearTimeout(wheel.current.timer)
    wheel.current.direction = 0
    marksRef.current?.style.removeProperty('--rail-fraction')
  }

  const browse = (event: React.WheelEvent, startAt?: WheelStart): void => {
    cancelHover()
    const from = startAt?.index ?? index
    if (event.ctrlKey || !event.deltaY || from == null || !count) {
      return
    }
    const input = wheel.current
    window.clearTimeout(input.timer)
    const steps = railWheelSteps(event.nativeEvent, pageSize)
    const direction = Math.sign(steps)
    // Respond to the first nudge immediately, then accumulate travel between wheel events.
    const start = !!startAt || input.direction !== direction
    const distance = start && Math.abs(steps) < 1 ? direction : steps
    const previous = start ? from : input.position
    input.direction = direction
    input.position = Math.max(0, Math.min(count - 1, previous + distance))
    const next = Math.round(input.position)
    if (open) {
      marksRef.current?.style.setProperty('--rail-fraction', String(input.position - next))
    }
    input.timer = window.setTimeout(resetWheel, 140)
    if (startAt) {
      startAt.preview(next)
    } else if (next !== Math.round(previous)) {
      move(next)
    }
  }

  const stepTo = (next: number): void => {
    resetWheel()
    move(next)
  }
  const onHoverArrow = useEffectEvent((event: KeyboardEvent) => {
    if (
      index == null ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
    ) {
      return
    }
    const toolbar = railRef.current
    const source = event.target
    if (
      !toolbar?.parentElement?.matches(':hover') ||
      !(source instanceof Element) ||
      toolbar.contains(source)
    ) {
      return
    }
    // Leave focus in this chat's composer and keep other panes' shortcuts local.
    const chat = toolbar.closest('[data-native-chat-root]')
    if (
      source !== document.body &&
      source !== chat &&
      !source.matches('[data-native-chat-scroll]') &&
      !isNativeChatPromptTarget(source)
    ) {
      return
    }
    if (source !== document.body && source.closest('[data-native-chat-root]') !== chat) {
      return
    }
    // An open suggestion list owns its composer's arrows.
    if (source.closest('[data-native-chat-prompt-editor][aria-expanded="true"]')) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    stepTo(index + (event.key === 'ArrowDown' ? 1 : -1))
  })
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => onHoverArrow(event)
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [open])

  return { browse, resetWheel, stepTo, cancelHover, hoverTick }
}
