import { useSyncExternalStore } from 'react'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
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

export function reportNativeChatHiddenCharacters(
  scopeKey: string | undefined,
  removed: HiddenCharacterRemoval | null
): void {
  if (removed && scopeKey) {
    removals.set(scopeKey, mergeHiddenCharacterRemovals(removals.get(scopeKey) ?? null, removed)!)
    notify()
  }
}

/** Text added to a draft from outside, without hidden characters; that draft's composer says what went. */
export function stripNativeChatAddedText(
  scopeKey: string | undefined,
  raw: string,
  around?: { before?: string; after?: string }
): string {
  const { text, removed } = stripHiddenPromptCharacters(raw, around)
  reportNativeChatHiddenCharacters(scopeKey, removed)
  return text
}

function stripSliceText(
  fragment: Fragment,
  removed: { total: HiddenCharacterRemoval | null; changed: boolean }
) {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach((node) => {
    if (!node.isText) {
      nodes.push(node.copy(stripSliceText(node.content, removed)))
      return
    }
    const stripped = stripHiddenPromptCharacters(node.text ?? '')
    removed.total = mergeHiddenCharacterRemovals(removed.total, stripped.removed)
    removed.changed ||= stripped.text !== node.text
    if (stripped.text) {
      nodes.push(node.type.schema.text(stripped.text, node.marks))
    }
  })
  return Fragment.fromArray(nodes)
}

/**
 * Editor props for slices from outside: a drop, or a paste the composer's own handler did not take.
 * The slice is stripped as it is parsed and its removal reported once it lands, so a paste that
 * inserts its plain text instead (which reports its own) never counts twice.
 */
export function nativeChatAddedSliceProps(scopeKey: string | undefined) {
  let pending: HiddenCharacterRemoval | null = null
  const settle = (landed: boolean): false => {
    reportNativeChatHiddenCharacters(scopeKey, landed ? pending : null)
    pending = null
    return false
  }
  return {
    transformPasted: (slice: Slice, view: EditorView): Slice => {
      // A drag within the draft moves its own text as it is.
      if (view.dragging) {
        return slice
      }
      const removed = { total: null as HiddenCharacterRemoval | null, changed: false }
      const content = stripSliceText(slice.content, removed)
      pending = removed.total
      return removed.changed ? new Slice(content, slice.openStart, slice.openEnd) : slice
    },
    handleDrop: (): false => settle(true),
    /** `sliceLands`: the paste inserts the parsed slice, not its own plain text. */
    settlePaste: (sliceLands: boolean): false => settle(sliceLands)
  }
}

export function clearNativeChatHiddenCharacters(scopeKey: string): void {
  if (removals.delete(scopeKey)) {
    notify()
  }
}

/** Drops the warnings of drafts being deleted, as their reply targets go. */
export function clearNativeChatHiddenCharactersWhere(matches: (scopeKey: string) => boolean): void {
  const gone = [...removals.keys()].filter(matches)
  gone.forEach((scopeKey) => removals.delete(scopeKey))
  if (gone.length > 0) {
    notify()
  }
}

export function useNativeChatHiddenCharacters(
  scopeKey: string | undefined
): HiddenCharacterRemoval | null {
  return useSyncExternalStore(subscribe, () => (scopeKey ? (removals.get(scopeKey) ?? null) : null))
}
