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

type UserInputContainer = Pick<HTMLElement, 'addEventListener' | 'removeEventListener'> & {
  ownerDocument: { defaultView: Pick<Window, 'addEventListener' | 'removeEventListener'> | null }
}

const CAPTURE = { capture: true }

function pointerIdOf(event: Event): number {
  return 'pointerId' in event && typeof event.pointerId === 'number' ? event.pointerId : 0
}

export function installTerminalPaneUserInputRecency(
  container: UserInputContainer,
  options: { now?: () => number; isTrusted?: (event: Event) => boolean } = {}
): {
  isRecent: () => boolean
  dispose: () => void
} {
  const recency = createTerminalPaneUserInputRecency(options.now ?? (() => performance.now()))
  const isTrusted = options.isTrusted ?? ((event: Event) => event.isTrusted)
  const view = container.ownerDocument.defaultView
  const onInput = (event: Event): void => {
    if (isTrusted(event)) {
      recency.input()
    }
  }
  const onPointerDown = (event: Event): void => {
    if (isTrusted(event)) {
      recency.pointerDown(pointerIdOf(event))
    }
  }
  const onPointerUp = (event: Event): void => {
    if (isTrusted(event)) {
      recency.pointerUp(pointerIdOf(event))
    }
  }
  const onPointerCancel = (event: Event): void => recency.pointerCancel(pointerIdOf(event))
  const onBlur = (): void => recency.reset()
  container.addEventListener('keydown', onInput, CAPTURE)
  container.addEventListener('compositionend', onInput, CAPTURE)
  container.addEventListener('pointerdown', onPointerDown, CAPTURE)
  view?.addEventListener('pointerup', onPointerUp, CAPTURE)
  view?.addEventListener('pointercancel', onPointerCancel, CAPTURE)
  view?.addEventListener('blur', onBlur)
  return {
    isRecent: recency.isRecent,
    dispose: () => {
      container.removeEventListener('keydown', onInput, CAPTURE)
      container.removeEventListener('compositionend', onInput, CAPTURE)
      container.removeEventListener('pointerdown', onPointerDown, CAPTURE)
      view?.removeEventListener('pointerup', onPointerUp, CAPTURE)
      view?.removeEventListener('pointercancel', onPointerCancel, CAPTURE)
      view?.removeEventListener('blur', onBlur)
      recency.reset()
    }
  }
}
