// Window-capture Escape guard for Feishu/Lark regex trigger saves across page, panel, and ancestor handlers.
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

function savingScopeFor(root: HTMLElement): Element {
  return (
    root.closest('[data-settings-card]') ??
    root.closest('[data-settings-screen]')?.parentElement ??
    root.closest('section') ??
    root
  )
}

function isEscapeTargetInSavingScope(root: HTMLElement, target: EventTarget | null): boolean {
  const doc = root.ownerDocument
  const win = doc.defaultView
  // Disabling inputs/buttons during save drops browser focus to body/documentElement.
  if (
    target === null ||
    target === win ||
    target === doc ||
    target === doc.body ||
    target === doc.documentElement
  ) {
    return true
  }
  if (!(target instanceof Node)) {
    return false
  }
  return target.contains(root) || savingScopeFor(root).contains(target)
}

/** Captures Escape ahead of document/ancestor/page/panel handlers while saving, or to cancel an idle editor. */
export function attachLarkRegexEscapeGuard(options: {
  root: HTMLElement
  saving: boolean
  onCancel?: () => void
}): () => void {
  const { root, saving, onCancel } = options
  const win = root.ownerDocument.defaultView ?? window
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) {
      return
    }
    if (!root.isConnected || root.closest('[hidden]') !== null) {
      return
    }
    if (hasVisibleOverlay({ ignoreContaining: root })) {
      return
    }
    if (saving) {
      if (!isEscapeTargetInSavingScope(root, event.target)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      return
    }
    if (onCancel && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }
  win.addEventListener('keydown', onKeyDown, true)
  return () => win.removeEventListener('keydown', onKeyDown, true)
}

/** Blocks Escape dismissal while saving and restores normal Escape behavior immediately after settle. */
export function useLarkRegexEscapeGuard(
  rootRef: RefObject<HTMLElement | null>,
  saving: boolean,
  onCancel?: () => void
): void {
  const onCancelRef = useRef(onCancel)
  useLayoutEffect(() => {
    onCancelRef.current = onCancel
  })
  const active = saving || onCancel !== undefined
  const hasCancel = onCancel !== undefined

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!active || !root) {
      return
    }
    return attachLarkRegexEscapeGuard({
      root,
      saving,
      onCancel: hasCancel ? () => onCancelRef.current?.() : undefined
    })
  }, [active, hasCancel, rootRef, saving])
}
