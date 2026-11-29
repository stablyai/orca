/** Copy-on-release and `/copy`+Enter land well inside this; an agent copying on its own later stays quiet. */
export const TERMINAL_USER_INPUT_RECENCY_MS = 2000

export function createTerminalPaneUserInputRecency(now: () => number) {
  let lastUserInputAt: number | null = null
  const activePointers = new Set<number>()
  return {
    input(): void {
      lastUserInputAt = now()
    },
    pointerDown(pointerId: number): void {
      activePointers.add(pointerId)
      lastUserInputAt = now()
    },
    /** A drag that started in this pane may be released anywhere in the window. */
    pointerUp(pointerId: number): void {
      if (activePointers.delete(pointerId)) {
        lastUserInputAt = now()
      }
    },
    pointerCancel(pointerId: number): void {
      activePointers.delete(pointerId)
    },
    reset(): void {
      activePointers.clear()
    },
    isRecent(): boolean {
      return lastUserInputAt !== null && now() - lastUserInputAt <= TERMINAL_USER_INPUT_RECENCY_MS
    }
  }
}

export function installTerminalPaneUserInputRecency(container: HTMLElement): {
  isRecent: () => boolean
  dispose: () => void
} {
  const recency = createTerminalPaneUserInputRecency(() => performance.now())
  const view = container.ownerDocument.defaultView
  const onInput = (event: Event): void => {
    if (event.isTrusted) {
      recency.input()
    }
  }
  const onPointerDown = (event: PointerEvent): void => {
    if (event.isTrusted) {
      recency.pointerDown(event.pointerId)
    }
  }
  const onPointerUp = (event: PointerEvent): void => {
    if (event.isTrusted) {
      recency.pointerUp(event.pointerId)
    }
  }
  const onPointerCancel = (event: PointerEvent): void => recency.pointerCancel(event.pointerId)
  const onBlur = (): void => recency.reset()
  container.addEventListener('keydown', onInput, true)
  container.addEventListener('compositionend', onInput, true)
  container.addEventListener('pointerdown', onPointerDown, true)
  view?.addEventListener('pointerup', onPointerUp, true)
  view?.addEventListener('pointercancel', onPointerCancel, true)
  view?.addEventListener('blur', onBlur)
  return {
    isRecent: recency.isRecent,
    dispose: () => {
      container.removeEventListener('keydown', onInput, true)
      container.removeEventListener('compositionend', onInput, true)
      container.removeEventListener('pointerdown', onPointerDown, true)
      view?.removeEventListener('pointerup', onPointerUp, true)
      view?.removeEventListener('pointercancel', onPointerCancel, true)
      view?.removeEventListener('blur', onBlur)
      recency.reset()
    }
  }
}
