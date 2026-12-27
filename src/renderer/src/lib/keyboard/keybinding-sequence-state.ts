import { useSyncExternalStore } from 'react'
import type { KeybindingSequencePendingSnapshot } from '#shared/keybindings/sequence-matcher'
import type { KeybindingActionId } from '#shared/keybindings/types'

export type SequenceActionContext = {
  target: EventTarget | null
  floatingWorkspaceFocused: boolean
  isCurrent?: () => boolean
}

export type SequenceActionRegistration = {
  canRun: (actionId: KeybindingActionId, context: SequenceActionContext) => boolean
  run: (
    actionId: KeybindingActionId,
    context: SequenceActionContext,
    event: KeyboardEvent | MouseEvent
  ) => boolean
}

const DEFAULT_ACTION_CONTEXT: SequenceActionContext = {
  target: null,
  floatingWorkspaceFocused: false
}

let pendingSnapshot: KeybindingSequencePendingSnapshot | null = null
let pendingContext: SequenceActionContext = DEFAULT_ACTION_CONTEXT
let cancelCallback: (() => void) | null = null
const listeners = new Set<() => void>()
const actionRegistrations = new Map<string, SequenceActionRegistration>()

function notifyListeners(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): KeybindingSequencePendingSnapshot | null {
  return pendingSnapshot
}

export function usePendingKeybindingSequence(): KeybindingSequencePendingSnapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function setPendingKeybindingSequence(
  next: KeybindingSequencePendingSnapshot | null,
  onCancel?: () => void,
  context: SequenceActionContext = DEFAULT_ACTION_CONTEXT
): void {
  const wasPending = pendingSnapshot !== null
  const isPending = next !== null
  pendingSnapshot = next
  pendingContext = isPending ? context : DEFAULT_ACTION_CONTEXT
  cancelCallback = isPending ? (onCancel ?? null) : null
  if (wasPending !== isPending) {
    // Suspend main-process single-chord interception while waiting for follow-up chords.
    window.api?.ui?.setShortcutRecorderFocused?.(isPending)
  }
  notifyListeners()
}

export function getPendingKeybindingSequenceContext(): SequenceActionContext {
  return pendingContext
}

export function runPendingSequenceHint(
  snapshot: KeybindingSequencePendingSnapshot,
  actionId: KeybindingActionId,
  event: MouseEvent
): void {
  if (snapshot !== pendingSnapshot) {
    return
  }
  const context = pendingContext
  cancelPendingKeybindingSequence()
  if (context.isCurrent?.() !== false) {
    runSequenceAction(actionId, context, event)
  }
}

export function cancelPendingKeybindingSequence(): void {
  if (!pendingSnapshot) {
    return
  }
  const cancel = cancelCallback
  setPendingKeybindingSequence(null)
  cancel?.()
}

export function registerSequenceActionRunner(
  scopeKey: string,
  registration: SequenceActionRegistration
): () => void {
  actionRegistrations.set(scopeKey, registration)
  return () => {
    if (actionRegistrations.get(scopeKey) === registration) {
      actionRegistrations.delete(scopeKey)
    }
  }
}

export function hasSequenceActionRunner(
  actionId: KeybindingActionId,
  context: SequenceActionContext = DEFAULT_ACTION_CONTEXT
): boolean {
  for (const registration of actionRegistrations.values()) {
    if (registration.canRun(actionId, context)) {
      return true
    }
  }
  return false
}

export function runSequenceAction(
  actionId: KeybindingActionId,
  context: SequenceActionContext,
  event: KeyboardEvent | MouseEvent
): boolean {
  for (const registration of actionRegistrations.values()) {
    if (registration.canRun(actionId, context) && registration.run(actionId, context, event)) {
      return true
    }
  }
  return false
}
