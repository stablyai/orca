import { useLayoutEffect } from 'react'
import { noteComposerLeavingWithDraft } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  appendPromptDocumentText,
  slicePromptDocument
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'

type MountedComposerInput = Pick<
  HTMLTextAreaElement,
  'value' | 'selectionStart' | 'selectionEnd'
> & { contains?: (node: Node | null) => boolean }

type MountedComposer = {
  input: MountedComposerInput
  isComposing: () => boolean
}
const inputs = new Map<string, Set<MountedComposer>>()
const panes = new Map<string, Set<() => boolean>>()
const listeners = new Set<() => void>()

/** Puts what is typed after a composer went away on the end of the draft it left. */
function goOnWithDraft(scopeKey: string): (typed: string, erased: number) => void {
  const left = readNativeChatComposerDraft(scopeKey)
  let { text } = left
  // Backspace takes characters as they are seen, and stops at a picked file or mention.
  const lastNode = left.document?.content?.at(-1)?.content?.at(-1)
  const plainEnd = left.document ? (lastNode?.type === 'text' && lastNode.text) || '' : left.text
  const characters = [
    ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(plainEnd)
  ]
  return (typed, erased) => {
    // Anything else that changed the draft since then keeps it.
    if (readNativeChatComposerDraft(scopeKey).text !== text) {
      return
    }
    const plainKept = erased > 0 ? (characters.at(-erased)?.index ?? 0) : plainEnd.length
    const kept = left.text.slice(0, left.text.length - plainEnd.length + plainKept)
    text = `${kept}${typed}`
    const keptDocument = left.document && slicePromptDocument(left.document, 0, kept.length)
    const document = appendPromptDocumentText(keptDocument, kept, text)
    updateNativeChatComposerDraft(scopeKey, { text, document }, 'deferred')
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
          input.selectionStart === input.value.length ? goOnWithDraft(scopeKey) : undefined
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
