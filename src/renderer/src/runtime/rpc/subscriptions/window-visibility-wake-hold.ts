/** A timed span in which parking treats a hidden window as shown; `onEnd` lets parking re-decide. */
export type WindowVisibilityWakeHold = {
  active: () => boolean
  /** Starts the span, or restarts it from now when one is already running. */
  extend: (holdMs: number) => void
  cancel: () => void
}

export function createWindowVisibilityWakeHold(onEnd: () => void): WindowVisibilityWakeHold {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    active: () => timer !== null,
    extend: (holdMs) => {
      cancel()
      timer = setTimeout(
        () => {
          timer = null
          onEnd()
        },
        Math.max(0, holdMs)
      )
    },
    cancel
  }
}
