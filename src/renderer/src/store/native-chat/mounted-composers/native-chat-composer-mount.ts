import type { NativeChatStagedVimRegister } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { useLayoutEffect } from 'react'
import { noteComposerLeavingWithDraft } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { MarkdownTextEdit } from '#shared/native-chat/input/composer/native-chat-markdown-line-edits'

type MountedComposerInput = Pick<
  HTMLTextAreaElement,
  'value' | 'selectionStart' | 'selectionEnd'
> & {
  contains?: (node: Node | null) => boolean
  applyTextEdit?: (edit: MarkdownTextEdit) => boolean
  readonly vimRevision?: number
  readonly vimRegister?: NativeChatStagedVimRegister
  acceptVimSend?: (revision?: number) => void
}

type MountedComposer = {
  input: MountedComposerInput
  isComposing: () => boolean
}
const inputs = new Map<string, Set<MountedComposer>>()
const panes = new Map<string, Set<() => boolean>>()
const listeners = new Set<() => void>()

let graphemes: Intl.Segmenter | undefined

/** The tab keeps the editor alive behind a prompt. Its edits preserve the caret, rich content and undo. */
function interruptedDraft(
  scopeKey: string,
  input: MountedComposerInput
): ((text: string) => void) | undefined {
  const { applyTextEdit } = input
  let draft = readNativeChatComposerDraft(scopeKey)
  if (!applyTextEdit) {
    return
  }
  return (text) => {
    if (readNativeChatComposerDraft(scopeKey) !== draft || input.value !== draft.text) {
      return
    }
    let from = input.selectionStart
    const to = input.selectionEnd
    if (!text && from === to) {
      if (!from || typeof Intl.Segmenter !== 'function') {
        return
      }
      graphemes ??= new Intl.Segmenter('und', { granularity: 'grapheme' })
      from = graphemes.segment(draft.text).containing(from - 1)?.index ?? from
    }
    const caret = from + text.length
    if (applyTextEdit({ changes: [{ from, to, text }], selection: { start: caret, end: caret } })) {
      draft = readNativeChatComposerDraft(scopeKey)
    }
  }
}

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
  input: MountedComposerInput | null,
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
        noteComposerLeavingWithDraft(
          document.activeElement,
          input.value,
          disabled || isComposing() ? undefined : interruptedDraft(scopeKey, input)
        )
      }
      owners.delete(owner)
      if (owners.size === 0) {
        inputs.delete(scopeKey)
      }
      notifyNativeChatComposerState()
    }
  }, [disabled, input, isComposing, scopeKey])
}

// An image-only send can consume the draft without changing the editor's text.
export function enterNativeChatComposerVimInsertAfterSend(scopeKey: string): void {
  for (const { input, isComposing } of inputs.get(scopeKey) ?? []) {
    if (!isComposing()) {
      input.acceptVimSend?.()
    }
  }
}

export function captureNativeChatComposerVimSend(scopeKey: string): () => void {
  const revisions = new Map<MountedComposerInput, number>()
  for (const { input } of inputs.get(scopeKey) ?? []) {
    if (input.vimRevision !== undefined) {
      revisions.set(input, input.vimRevision)
    }
  }
  return () => {
    for (const { input, isComposing } of inputs.get(scopeKey) ?? []) {
      const revision = revisions.get(input)
      if (revision !== undefined && !isComposing()) {
        input.acceptVimSend?.(revision)
      }
    }
  }
}

export function nativeChatComposerVimRegisters(scopeKey: string) {
  return [...(inputs.get(scopeKey) ?? [])].flatMap(({ input }) => input.vimRegister ?? [])
}

export function isNativeChatComposerComposing(scopeKey: string): boolean {
  return [...(inputs.get(scopeKey) ?? [])].some((owner) => owner.isComposing())
}

export function nativeChatComposerSelection(
  scopeKey: string
): { from: number; to: number } | undefined {
  for (const { input } of inputs.get(scopeKey) ?? []) {
    if (input.contains?.(document.activeElement)) {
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
      const composing = isNativeChatComposerComposing(sourceScope)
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
