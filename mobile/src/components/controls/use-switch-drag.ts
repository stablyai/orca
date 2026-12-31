type SwitchDragArgs = {
  value: boolean
  disabled: boolean
  /** Knob travel in points. */
  travel: number
  onChange: (value: boolean) => void
}

function noRef(): void {}

/** Pages only (use-switch-drag.web.ts): elsewhere a switch answers taps. */
export function useSwitchDrag(_args: SwitchDragArgs): {
  trackRef: () => void
  dragged: boolean | null
} {
  return { trackRef: noRef, dragged: null }
}
