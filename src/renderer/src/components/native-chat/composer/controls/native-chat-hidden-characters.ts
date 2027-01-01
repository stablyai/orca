import { useSyncExternalStore } from 'react'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import {
  mayHideCharacters,
  mergeHiddenCharacterRemovals,
  stripHiddenPromptCharacters,
  type HiddenCharacterRemoval,
  type textAround
} from '../../../../../../shared/text/prompt-hidden-characters'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'

// Per draft scope: the editor, the paste hooks and the composer's notice each reach it by scope.
const removals = new Map<string, HiddenCharacterRemoval>()
const listeners = createListenerSet()

export function reportNativeChatHiddenCharacters(
  scopeKey: string | undefined,
  removed: HiddenCharacterRemoval | null
): void {
  if (removed && scopeKey) {
    removals.set(scopeKey, mergeHiddenCharacterRemovals(removals.get(scopeKey) ?? null, removed)!)
    listeners.notify()
  }
}

/** Text added to a draft from outside, without hidden characters; that draft's composer says what went.
 *  `around` is the draft on either side when the text goes in between. */
export function stripNativeChatAddedText(
  scopeKey: string | undefined,
  raw: string,
  around?: ReturnType<typeof textAround>
): string {
  const { text, removed } = stripHiddenPromptCharacters(raw, around)
  reportNativeChatHiddenCharacters(scopeKey, removed)
  return text
}

/**
 * Editor props for slices from outside: a drop, or a paste the composer's own handler did not take.
 * The slice is stripped as it is parsed and its removal reported once it lands, so a paste that
 * inserts its plain text instead (which reports its own) never counts twice.
 */
export function nativeChatAddedSliceProps(scopeKey: string | undefined) {
  let pending: HiddenCharacterRemoval | null = null
  const strip = (fragment: Fragment): Fragment => {
    const nodes: ProseMirrorNode[] = []
    fragment.forEach((node) => {
      if (!node.isText) {
        nodes.push(node.copy(strip(node.content)))
        return
      }
      const { text, removed } = stripHiddenPromptCharacters(node.text ?? '')
      pending = mergeHiddenCharacterRemovals(pending, removed)
      if (text) {
        nodes.push(node.type.schema.text(text, node.marks))
      }
    })
    return Fragment.fromArray(nodes)
  }
  const settle = (landed: boolean): false => {
    reportNativeChatHiddenCharacters(scopeKey, landed ? pending : null)
    pending = null
    return false
  }
  return {
    transformPasted: (slice: Slice, view: EditorView): Slice => {
      // A drag within the draft moves its own text as it is; a clean slice is not rebuilt.
      if (
        view.dragging ||
        !mayHideCharacters(slice.content.textBetween(0, slice.content.size, '\n'))
      ) {
        return slice
      }
      pending = null
      return new Slice(strip(slice.content), slice.openStart, slice.openEnd)
    },
    handleDrop: (): false => settle(true),
    /** `sliceLands`: the paste inserts the parsed slice, not its own plain text. */
    settlePaste: (sliceLands: boolean): false => settle(sliceLands)
  }
}

export function clearNativeChatHiddenCharacters(scopeKey: string): void {
  if (removals.delete(scopeKey)) {
    listeners.notify()
  }
}

export function useNativeChatHiddenCharacters(
  scopeKey: string | undefined
): HiddenCharacterRemoval | null {
  return useSyncExternalStore(listeners.subscribe, () =>
    scopeKey ? (removals.get(scopeKey) ?? null) : null
  )
}
