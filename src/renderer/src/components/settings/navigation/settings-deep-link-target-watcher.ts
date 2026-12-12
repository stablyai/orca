/** Async rows can mount after the scroll effect; observe them so pending deep links resume. */
export const TARGET_WAIT_TIMEOUT_MS = 5000

export type SettingsDeepLinkTargetWatch = {
  cancel: () => void
  /** False once the watch has reached any outcome or was cancelled. */
  isActive: () => boolean
  /** Runs `listener` once, in a microtask after the outcome callback (or cancel) has returned. */
  whenSettled: (listener: () => void) => () => void
  /** Focus watches only: which navigation generation owns it, and whether it is the pre-reveal hold. */
  kind?: 'hold' | 'focus'
  gen?: number | null
}

/** Shared settle bookkeeping: listeners run after the outcome code, so handoffs are already installed. */
export function createSettleNotifier(): {
  isSettled: () => boolean
  markSettled: () => void
  notify: () => void
  whenSettled: (listener: () => void) => () => void
} {
  let settled = false
  let notified = false
  const listeners = new Set<() => void>()
  const run = (listener: () => void): void => {
    queueMicrotask(() => {
      if (listeners.delete(listener)) {
        listener()
      }
    })
  }
  return {
    isSettled: () => settled,
    markSettled: () => {
      settled = true
    },
    notify: () => {
      if (notified) {
        return
      }
      notified = true
      for (const listener of listeners) {
        run(listener)
      }
    },
    whenSettled: (listener) => {
      listeners.add(listener)
      if (notified) {
        run(listener)
      }
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

export function watchForSettingsDeepLinkTarget(args: {
  root: HTMLElement | null
  isTargetPresent: () => boolean
  onTargetPresent: () => void
  onTimeout?: () => void
  timeoutMs?: number
  isTargetUnavailable?: () => boolean
  waitForLayout?: boolean
  /** Also re-check on attribute changes, e.g. a mounted row revealed by dropping `hidden`. */
  observeAttributes?: boolean
  cancelOnInteraction?: boolean
  /** Cancel on the user's own pointer or key input only, not on the page's programmatic scroll or focus. */
  cancelOnUserInput?: boolean
  /** Also cancel on wheel input, which scrolls the pane without a pointer or key event. */
  cancelOnWheel?: boolean
  onCancel?: () => void
}): SettingsDeepLinkTargetWatch {
  const root = args.root ?? (typeof document === 'undefined' ? null : document.body)
  const notifier = createSettleNotifier()
  if (!root || typeof MutationObserver === 'undefined') {
    // Nothing can observe the target: report one unavailable outcome so the caller releases its pending state.
    notifier.markSettled()
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) {
        args.onTimeout?.()
      }
      notifier.notify()
    })
    return {
      cancel: () => {
        cancelled = true
      },
      isActive: () => false,
      whenSettled: notifier.whenSettled
    }
  }
  const owner = root.ownerDocument
  let settled = false
  let observer: MutationObserver | null = null
  let timeout: number | null = null
  let frame: number | null = null
  const scrollPositions = new Map<Element, { top: number; left: number }>([
    [root, { top: root.scrollTop, left: root.scrollLeft }]
  ])
  const interactionEvents = args.cancelOnInteraction
    ? ['pointerdown', 'click', 'keydown', 'input', 'focusin', 'scroll']
    : args.cancelOnUserInput
      ? args.cancelOnWheel
        ? ['pointerdown', 'keydown', 'wheel']
        : ['pointerdown', 'keydown']
      : []
  const finish = (): void => {
    if (settled) {
      return
    }
    settled = true
    notifier.markSettled()
    observer?.disconnect()
    observer = null
    if (frame !== null) {
      cancelAnimationFrame(frame)
    }
    frame = null
    if (timeout !== null) {
      window.clearTimeout(timeout)
    }
    timeout = null
    for (const name of interactionEvents) {
      owner.removeEventListener(name, onInteraction, true)
    }
  }
  const onInteraction = (event: Event): void => {
    if (event.type === 'scroll') {
      const target = event.target === owner ? owner.scrollingElement : event.target
      if (target instanceof Element) {
        const before = scrollPositions.get(target)
        if (target.scrollTop === (before?.top ?? 0) && target.scrollLeft === (before?.left ?? 0)) {
          return
        }
      }
    }
    finish()
    args.onCancel?.()
    notifier.notify()
  }
  const check = (): void => {
    if (settled) {
      return
    }
    if (args.isTargetPresent()) {
      if (args.waitForLayout && frame === null) {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = null
            if (settled) {
              return
            }
            if (!args.isTargetPresent()) {
              check()
              return
            }
            finish()
            args.onTargetPresent()
            notifier.notify()
          })
        })
      } else if (!args.waitForLayout) {
        finish()
        args.onTargetPresent()
        notifier.notify()
      }
    } else if (args.isTargetUnavailable?.()) {
      finish()
      args.onTimeout?.()
      notifier.notify()
    }
  }
  observer = new MutationObserver(check)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: Boolean(args.isTargetUnavailable) || args.observeAttributes === true
  })
  timeout = window.setTimeout(() => {
    finish()
    args.onTimeout?.()
    notifier.notify()
  }, args.timeoutMs ?? TARGET_WAIT_TIMEOUT_MS)
  for (const name of interactionEvents) {
    owner.addEventListener(name, onInteraction, true)
  }
  check()
  return {
    cancel: () => {
      finish()
      notifier.notify()
    },
    isActive: () => !settled,
    whenSettled: notifier.whenSettled
  }
}
