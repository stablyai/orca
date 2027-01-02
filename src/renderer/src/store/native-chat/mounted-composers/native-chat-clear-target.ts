import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

const SUBAGENT_SHEET_SELECTOR = `[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`

export type NativeChatClearTarget = {
  /** Whether this pane is currently visible, focused, and eligible for `/clear`. */
  canClear: () => boolean
  /** Runs the pane's exact `/clear` reset path without touching the composer draft. */
  clear: () => boolean
}

const clearTargets = new Map<HTMLElement, NativeChatClearTarget>()

export function registerNativeChatClearTarget(
  root: HTMLElement,
  target: NativeChatClearTarget
): () => void {
  clearTargets.set(root, target)
  return () => {
    if (clearTargets.get(root) === target) {
      clearTargets.delete(root)
    }
  }
}

function resolveFocusElement(eventTarget?: EventTarget | null): Element | null {
  if (
    eventTarget instanceof Element &&
    eventTarget.ownerDocument === document &&
    eventTarget !== document.body &&
    eventTarget !== document.documentElement
  ) {
    return eventTarget
  }
  if (
    eventTarget instanceof Node &&
    eventTarget.ownerDocument === document &&
    eventTarget.parentElement !== null &&
    eventTarget.parentElement !== document.body &&
    eventTarget.parentElement !== document.documentElement
  ) {
    return eventTarget.parentElement
  }
  const active = document.activeElement
  return active && active !== document.body && active !== document.documentElement ? active : null
}

/** Resolves the clearable Native Chat pane that currently owns focus, or null when none does. */
export function resolveFocusedNativeChatClearTarget(
  eventTarget?: EventTarget | null
): NativeChatClearTarget | null {
  if (typeof document === 'undefined' || isModalBackdropShown()) {
    return null
  }
  const start = resolveFocusElement(eventTarget)
  if (!start) {
    return null
  }
  for (let node: Element | null = start; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) {
      continue
    }
    const target = clearTargets.get(node)
    if (!target) {
      continue
    }
    if (!node.isConnected || node.querySelector(SUBAGENT_SHEET_SELECTOR) !== null) {
      return null
    }
    return target.canClear() ? target : null
  }
  return null
}

export function canClearFocusedNativeChat(eventTarget?: EventTarget | null): boolean {
  return resolveFocusedNativeChatClearTarget(eventTarget) !== null
}

export function clearFocusedNativeChat(eventTarget?: EventTarget | null): boolean {
  return resolveFocusedNativeChatClearTarget(eventTarget)?.clear() ?? false
}
