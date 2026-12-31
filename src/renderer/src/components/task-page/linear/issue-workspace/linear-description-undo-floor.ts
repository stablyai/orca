import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { undoDepth } from '@tiptap/pm/history'

const undoFloor = new PluginKey<number>('linearDescriptionUndoFloor')

/** Keeps undo from going below the depth last given to `setLinearDescriptionUndoFloor`. */
export const LinearDescriptionUndoFloor = Extension.create({
  name: 'linearDescriptionUndoFloor',
  addProseMirrorPlugins() {
    return [
      new Plugin<number>({
        key: undoFloor,
        state: {
          init: () => 0,
          apply: (transaction, floor) => transaction.getMeta(undoFloor) ?? floor
        },
        filterTransaction: (transaction, state) =>
          !isUndo(transaction) || undoDepth(state) > (undoFloor.getState(state) ?? 0)
      })
    ]
  }
})

export function setLinearDescriptionUndoFloor(editor: Editor, depth: number): void {
  editor.view.dispatch(editor.state.tr.setMeta(undoFloor, depth))
}

function isUndo(transaction: Transaction): boolean {
  const history: { redo: boolean } | undefined = transaction.getMeta('history$')
  return history?.redo === false
}
