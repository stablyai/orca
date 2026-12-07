import type { IDisposable, Terminal } from '@xterm/xterm'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation,
  isTerminalMiddleClickActivation
} from './terminal-link-activation'
import { isXtermMouseReport } from '../../input/pointer/terminal-pointer-input-sequences'

const CAPTURE_LISTENER_OPTIONS = { capture: true } as const
const MAX_DEFERRED_PTY_INPUT_FRAMES = 64

type DeferredPtyInput = {
  data: string
  forward: (data: string) => void
}

export type TerminalLinkPtyMouseSuppression = IDisposable & {
  claimAction: () => boolean
  /** For a direct open: claims a still-held press; false once this gesture's press went to the PTY. */
  claimDirectAction: () => boolean
  handlePtyInput: (data: string, forward: (data: string) => void) => void
}

export function installTerminalLinkPtyMouseSuppression(
  terminal: Terminal,
  shouldSuppressMouseEvent: (event: MouseEvent) => boolean,
  shouldDeferPlainMouseEvent: (event: MouseEvent) => boolean = () => false,
  shouldContinueDeferring: (event: MouseEvent) => boolean = () => true,
  shouldDeferDirectMouseEvent: (event: MouseEvent) => boolean = () => false
): TerminalLinkPtyMouseSuppression {
  const terminalElement = terminal.element
  const ownerDocument = terminalElement?.ownerDocument
  const ownerWindow = ownerDocument?.defaultView
  let previousMouseEventsRequireAlt: boolean | null = null
  let restoreQueued = false
  let deferredPtyInput: DeferredPtyInput[] | null = null
  let capturesPtyInput = false
  let actionClaimed = false
  // This gesture's held press already reached the PTY, so the terminal app owns its release.
  let releasedToPty = false
  let deferredInputFallbackTimer: number | null = null
  let deferredListenersInstalled = false

  const restore = (): void => {
    restoreQueued = false
    if (previousMouseEventsRequireAlt === null) {
      return
    }
    terminal.options.mouseEventsRequireAlt = previousMouseEventsRequireAlt
    previousMouseEventsRequireAlt = null
    ownerDocument?.removeEventListener('mouseup', queueRestore)
    ownerWindow?.removeEventListener('blur', restore)
  }
  const queueRestore = (): void => {
    if (restoreQueued || previousMouseEventsRequireAlt === null) {
      return
    }
    restoreQueued = true
    queueMicrotask(restore)
  }
  const finishDeferredInput = (): void => {
    if (deferredInputFallbackTimer !== null) {
      ownerWindow?.clearTimeout(deferredInputFallbackTimer)
      deferredInputFallbackTimer = null
    }
    const deferred = deferredPtyInput
    const shouldForward = deferred !== null && !actionClaimed
    deferredPtyInput = null
    capturesPtyInput = false
    actionClaimed = false
    removeDeferredListeners()
    if (shouldForward) {
      releasedToPty = true
      for (const input of deferred) {
        input.forward(input.data)
      }
    }
  }
  const captureCurrentMouseEvent = (): void => {
    capturesPtyInput = true
  }
  const handleMouseDown = (event: MouseEvent): void => {
    finishDeferredInput()
    releasedToPty = false
    if (
      ((isTerminalLinkActionActivation(event) || isTerminalMiddleClickActivation(event)) &&
        shouldDeferPlainMouseEvent(event)) ||
      (isTerminalLinkDirectActivation(event) && shouldDeferDirectMouseEvent(event))
    ) {
      deferredPtyInput = []
      addDeferredListeners()
      captureCurrentMouseEvent()
      return
    }
    if (!isTerminalLinkDirectActivation(event) || !shouldSuppressMouseEvent(event)) {
      return
    }
    restore()
    previousMouseEventsRequireAlt = Boolean(terminal.options.mouseEventsRequireAlt)
    // Why: an Orca-owned link gesture must not also reach a mouse-aware child TUI.
    terminal.options.mouseEventsRequireAlt = true
    ownerDocument?.addEventListener('mouseup', queueRestore)
    ownerWindow?.addEventListener('blur', restore)
  }
  const handleDeferredMouseEvent = (): void => {
    if (deferredPtyInput !== null) {
      captureCurrentMouseEvent()
    }
  }
  const releaseIneligibleDrag = (event: MouseEvent): void => {
    if (deferredPtyInput !== null && !shouldContinueDeferring(event)) {
      finishDeferredInput()
    }
  }
  const releaseCurrentMouseEvent = (): void => {
    capturesPtyInput = false
  }
  const queueDeferredInputFallback = (): void => {
    if (deferredPtyInput !== null) {
      if (deferredInputFallbackTimer !== null) {
        ownerWindow?.clearTimeout(deferredInputFallbackTimer)
      }
      deferredInputFallbackTimer = ownerWindow?.setTimeout(finishDeferredInput, 0) ?? null
    }
  }
  const handleBlur = (): void => {
    finishDeferredInput()
    restore()
  }
  const addDeferredListeners = (): void => {
    if (deferredListenersInstalled) {
      return
    }
    deferredListenersInstalled = true
    ownerDocument?.addEventListener('mousemove', handleDeferredMouseEvent, CAPTURE_LISTENER_OPTIONS)
    ownerDocument?.addEventListener('mousemove', releaseIneligibleDrag)
    ownerDocument?.addEventListener('mouseup', handleDeferredMouseEvent, CAPTURE_LISTENER_OPTIONS)
    ownerDocument?.addEventListener('mouseleave', finishDeferredInput)
    ownerWindow?.addEventListener('mousedown', releaseCurrentMouseEvent)
    ownerWindow?.addEventListener('mousemove', releaseCurrentMouseEvent)
    ownerWindow?.addEventListener('mouseup', releaseCurrentMouseEvent)
    // The winning file handler can stop mouseup before it reaches the window.
    ownerDocument?.addEventListener('mouseup', queueDeferredInputFallback, CAPTURE_LISTENER_OPTIONS)
    ownerWindow?.addEventListener('click', queueDeferredInputFallback)
    ownerWindow?.addEventListener('blur', handleBlur)
  }
  const removeDeferredListeners = (): void => {
    if (!deferredListenersInstalled) {
      return
    }
    deferredListenersInstalled = false
    ownerDocument?.removeEventListener(
      'mousemove',
      handleDeferredMouseEvent,
      CAPTURE_LISTENER_OPTIONS
    )
    ownerDocument?.removeEventListener('mousemove', releaseIneligibleDrag)
    ownerDocument?.removeEventListener(
      'mouseup',
      handleDeferredMouseEvent,
      CAPTURE_LISTENER_OPTIONS
    )
    ownerDocument?.removeEventListener('mouseleave', finishDeferredInput)
    ownerWindow?.removeEventListener('mousedown', releaseCurrentMouseEvent)
    ownerWindow?.removeEventListener('mousemove', releaseCurrentMouseEvent)
    ownerWindow?.removeEventListener('mouseup', releaseCurrentMouseEvent)
    ownerDocument?.removeEventListener(
      'mouseup',
      queueDeferredInputFallback,
      CAPTURE_LISTENER_OPTIONS
    )
    ownerWindow?.removeEventListener('click', queueDeferredInputFallback)
    ownerWindow?.removeEventListener('blur', handleBlur)
  }

  terminalElement?.addEventListener('mousedown', handleMouseDown, CAPTURE_LISTENER_OPTIONS)
  terminalElement?.addEventListener('mouseup', queueRestore, CAPTURE_LISTENER_OPTIONS)
  const claimAction = (): boolean => {
    if (deferredPtyInput === null || actionClaimed) {
      return false
    }
    actionClaimed = true
    return true
  }
  return {
    claimAction,
    claimDirectAction: () => {
      claimAction()
      return !releasedToPty
    },
    handlePtyInput: (data, forward) => {
      if (deferredPtyInput !== null && capturesPtyInput && isXtermMouseReport(data)) {
        if (deferredPtyInput.length >= MAX_DEFERRED_PTY_INPUT_FRAMES) {
          finishDeferredInput()
          forward(data)
          return
        }
        deferredPtyInput.push({ data, forward })
        return
      }
      forward(data)
    },
    dispose: () => {
      finishDeferredInput()
      restore()
      terminalElement?.removeEventListener('mousedown', handleMouseDown, CAPTURE_LISTENER_OPTIONS)
      terminalElement?.removeEventListener('mouseup', queueRestore, CAPTURE_LISTENER_OPTIONS)
    }
  }
}
