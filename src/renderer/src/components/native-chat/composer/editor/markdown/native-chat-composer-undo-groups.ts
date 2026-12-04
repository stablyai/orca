import { Extension } from '@tiptap/core'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import type { Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'

type ChangeKind = 'insert' | 'delete' | 'other'

function changeKind(tr: Transaction): ChangeKind | null {
  if (!tr.docChanged) {
    return null
  }
  const event = tr.getMeta('uiEvent')
  if (event === 'paste' || event === 'drop' || event === 'cut') {
    return 'other'
  }
  // An IME replaces its own preedit on every key; all of it is typing.
  if (tr.getMeta('composition') !== undefined) {
    return 'insert'
  }
  const [step] = tr.steps
  if (tr.steps.length !== 1 || !(step instanceof ReplaceStep)) {
    return 'other'
  }
  const inserts = step.slice.size > 0
  const deletes = step.to > step.from
  return inserts === deletes ? 'other' : inserts ? 'insert' : 'delete'
}

/** Undo steps follow the kind of change: typing, deleting, and pasting or Markdown key edits each
 *  undo on their own, while a run of one kind still groups by time as before. */
export const NativeChatComposerUndoGroups = Extension.create<
  Record<string, never>,
  { last: ChangeKind | null }
>({
  name: 'nativeChatComposerUndoGroups',
  addStorage: () => ({ last: null }),
  dispatchTransaction({ transaction, next }) {
    if (isHistoryTransaction(transaction)) {
      this.storage.last = null
    } else {
      const kind = changeKind(transaction)
      if (kind) {
        if (this.storage.last && (kind !== this.storage.last || kind === 'other')) {
          closeHistory(transaction)
        }
        this.storage.last = kind
      }
    }
    next(transaction)
  }
})
