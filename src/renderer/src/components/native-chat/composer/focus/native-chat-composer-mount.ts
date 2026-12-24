import { useLayoutEffect } from 'react'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { noteComposerLeavingWithDraft } from '../../prompts/native-chat-prompt-card-draft-handoff'

type MountedComposer = {
  input: NativeChatComposerInput
  isComposing: () => boolean
}
const inputs = new Map<string, Set<MountedComposer>>()
const panes = new Map<string, Set<() => boolean>>()
const listeners = new Set<() => void>()

export function notifyNativeChatComposerState(): void {
  // React may replace an owner in one commit; observe the settled registry and IME value.
  queueMicrotask(() => {
    for (const listener of listeners) {
      listener()
    }
  })
}

export function registerNativeChatPane(tabId: string, isActionable: () => boolean): () => void {
  const owners = panes.get(tabId) ?? new Set()
  panes.set(tabId, owners)
  owners.add(isActionable)
  notifyNativeChatComposerState()
  return () => {
    owners.delete(isActionable)
    if (owners.size === 0) {
      panes.delete(tabId)
    }
    notifyNativeChatComposerState()
  }
}

export function useNativeChatComposerMount(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  isComposing: () => boolean,
  disabled: boolean
): void {
  useLayoutEffect(() => {
    if (!input) {
      return
    }
    const owners = inputs.get(scopeKey) ?? new Set()
    inputs.set(scopeKey, owners)
    const owner = { input, isComposing }
    owners.add(owner)
    notifyNativeChatComposerState()
    return () => {
      // Layout cleanup runs before React removes the editor, so focus is still readable.
      if (input.contains?.(document.activeElement)) {
        noteComposerLeavingWithDraft(document.activeElement, input.value)
      }
      owners.delete(owner)
      if (owners.size === 0) {
        inputs.delete(scopeKey)
      }
      notifyNativeChatComposerState()
    }
  }, [disabled, input, isComposing, scopeKey])
}

// 目录按钮取得键盘焦点后，仅在该作用域只有一处编辑器时沿用其选区。
export function nativeChatComposerSelection(
  scopeKey: string,
  allowSingle = false
): { from: number; to: number } | undefined {
  const owners = inputs.get(scopeKey)
  for (const { input } of owners ?? []) {
    if (input.contains?.(document.activeElement) || (allowSingle && owners?.size === 1)) {
      return { from: input.selectionStart, to: input.selectionEnd }
    }
  }
  return undefined
}

/** Publication precedes React mounting, especially when the workbench is still loading. */
export function waitForNativeChatComposerHandoff(
  sourceScope: string,
  destinationTabId: string,
  signal: AbortSignal,
  destinationReadyTimeoutMs?: number
): Promise<void> {
  return new Promise((resolve) => {
    let destinationReadyTimedOut = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const finish = (): void => {
      listeners.delete(check)
      signal.removeEventListener('abort', finish)
      if (timeout !== undefined) {
        clearTimeout(timeout)
      }
      resolve()
    }
    const check = (): void => {
      const ready = [...(panes.get(destinationTabId) ?? [])].some((isActionable) => isActionable())
      const composing = [...(inputs.get(sourceScope) ?? [])].some((owner) => owner.isComposing())
      if (((ready || destinationReadyTimedOut) && !composing) || signal.aborted) {
        finish()
      }
    }
    listeners.add(check)
    signal.addEventListener('abort', finish, { once: true })
    if (destinationReadyTimeoutMs !== undefined) {
      timeout = setTimeout(() => {
        destinationReadyTimedOut = true
        check()
      }, destinationReadyTimeoutMs)
    }
    check()
  })
}
