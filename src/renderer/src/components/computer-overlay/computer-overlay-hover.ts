export type OverlayHover = {
  enter(control: string): void
  /** Also for a control that is removed: a removed element never reports the pointer leaving it. */
  leave(control: string): void
}

/** The overlay window takes clicks only while the pointer is over one of its controls. */
export function createOverlayHover(setInteractive: (value: boolean) => void): OverlayHover {
  const over = new Set<string>()
  return {
    enter(control) {
      over.add(control)
      setInteractive(true)
    },
    leave(control) {
      over.delete(control)
      setInteractive(over.size > 0)
    }
  }
}
