import { useSyncExternalStore } from 'react'
import type { KeybindingSequencePendingSnapshot } from '#shared/keybindings/sequence-matcher'
import type { KeybindingActionId } from '#shared/keybindings/types'

export type SequenceActionRunner = (actionId: KeybindingActionId) => boolean

let pendingSnapshot: KeybindingSequencePendingSnapshot | null = null
let cancelCallback: (() => void) | null = null
const listeners = new Set<() => void>()
const actionRunners = new Map<string, SequenceActionRunner>()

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
  onCancel?: () => void
): void {
  const wasPending = pendingSnapshot !== null
  const isPending = next !== null
  pendingSnapshot = next
  cancelCallback = isPending ? (onCancel ?? null) : null
  if (wasPending !== isPending) {
    // Suspend main-process single-chord interception while waiting for follow-up chords.
    window.api?.ui?.setShortcutRecorderFocused?.(isPending)
  }
  notifyListeners()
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
  runner: SequenceActionRunner
): () => void {
  actionRunners.set(scopeKey, runner)
  return () => {
    if (actionRunners.get(scopeKey) === runner) {
      actionRunners.delete(scopeKey)
    }
  }
}

export function runSequenceAction(actionId: KeybindingActionId): boolean {
  for (const runner of actionRunners.values()) {
    if (runner(actionId)) {
      return true
    }
  }
  return false
}
