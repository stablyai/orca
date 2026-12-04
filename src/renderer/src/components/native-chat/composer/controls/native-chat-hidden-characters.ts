import { useSyncExternalStore } from 'react'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  mergeHiddenCharacterRemovals,
  stripHiddenPromptCharacters,
  type HiddenCharacterRemoval
} from '../../../../../../shared/text/prompt-hidden-characters'

// Per draft scope, so text added to a chat that isn't showing still warns when that chat opens.
const removals = new Map<string, HiddenCharacterRemoval>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Text added to a draft from outside, without hidden characters; that draft's composer says what went. */
export function stripNativeChatAddedText(
  scopeKey: string | undefined,
  raw: string,
  around?: { before?: string; after?: string }
): string {
  const { text, removed } = stripHiddenPromptCharacters(raw, around)
  if (removed && scopeKey) {
    removals.set(scopeKey, mergeHiddenCharacterRemovals(removals.get(scopeKey) ?? null, removed)!)
    notify()
  }
  return text
}

function mapTextNodes(fragment: Fragment, map: (text: string) => string): Fragment {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach((node) => {
    if (!node.isText) {
      nodes.push(node.copy(mapTextNodes(node.content, map)))
      return
    }
    const text = map(node.text ?? '')
    if (text) {
      nodes.push(node.type.schema.text(text, node.marks))
    }
  })
  return Fragment.fromArray(nodes)
}

/** A dropped slice's text, stripped as pasted text is. */
export function stripNativeChatAddedSlice(scopeKey: string | undefined, slice: Slice): Slice {
  const content = mapTextNodes(slice.content, (text) => stripNativeChatAddedText(scopeKey, text))
  return new Slice(content, slice.openStart, slice.openEnd)
}

export function clearNativeChatHiddenCharacters(scopeKey: string): void {
  if (removals.delete(scopeKey)) {
    notify()
  }
}

export function useNativeChatHiddenCharacters(
  scopeKey: string | undefined
): HiddenCharacterRemoval | null {
  return useSyncExternalStore(subscribe, () => (scopeKey ? (removals.get(scopeKey) ?? null) : null))
}
