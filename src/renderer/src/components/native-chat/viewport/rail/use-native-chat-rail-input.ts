import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isNativeChatPromptTarget } from '@/lib/text-input/focus/editable-target'
import { railWheelSteps } from './native-chat-rail-wheel'

export function useNativeChatRailInput({
  railRef,
  containerRef,
  marksRef,
  visible,
  open,
  index,
  count,
  pageSize,
  move
}: {
  railRef: React.RefObject<HTMLDivElement | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  marksRef: React.RefObject<HTMLDivElement | null>
  visible: boolean
  open: boolean
  index: number | null | undefined
  count: number
  pageSize: number
  move: (index: number) => void
}): {
  browse: (event: React.WheelEvent) => void
  resetWheel: () => void
  stepTo: (index: number) => void
} {
  const wheel = useRef({ position: 0, direction: 0, timer: 0 })
  useLayoutEffect(() => {
    const input = wheel.current
    return () => window.clearTimeout(input.timer)
  }, [])
  // React's root wheel listener is passive; only a non-passive veto can keep the rail popup from scrolling the transcript.
  const vetoWheel = useEffectEvent((event: WheelEvent): void => {
    if (event.ctrlKey || index == null) {
      return
    }
    event.preventDefault()
  })
  // React's root wheel listener is passive; only a non-passive veto can keep the rail popup from
  // scrolling the transcript. The container only exists while the rail renders, so visibility is
  // what re-runs this effect: a rail that grows its first messages or re-appears after a resize
  // mounts a fresh overlay that must not be left without the veto.
  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    const container = containerRef.current
    if (!container) {
      return
    }
    const veto = (event: WheelEvent): void => vetoWheel(event)
    container.addEventListener('wheel', veto, { passive: false })
    return () => container.removeEventListener('wheel', veto)
  }, [visible, containerRef])

  const resetWheel = (): void => {
    window.clearTimeout(wheel.current.timer)
    wheel.current.direction = 0
    marksRef.current?.style.removeProperty('--rail-fraction')
  }

  const browse = (event: React.WheelEvent): void => {
    if (event.ctrlKey || !event.deltaY || index == null || !count) {
      return
    }
    const input = wheel.current
    window.clearTimeout(input.timer)
    const steps = railWheelSteps(event.nativeEvent, pageSize)
    const direction = Math.sign(steps)
    // Respond to the first nudge immediately, then accumulate travel between wheel events.
    const start = input.direction !== direction
    const distance = start && Math.abs(steps) < 1 ? direction : steps
    const previous = start ? index : input.position
    input.direction = direction
    input.position = Math.max(0, Math.min(count - 1, previous + distance))
    const next = Math.round(input.position)
    if (open) {
      marksRef.current?.style.setProperty('--rail-fraction', String(input.position - next))
    }
    input.timer = window.setTimeout(resetWheel, 140)
    if (next !== Math.round(previous)) {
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

  return { browse, resetWheel, stepTo }
}
