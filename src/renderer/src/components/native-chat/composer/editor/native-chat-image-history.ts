import type { Node } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { Step, StepResult } from '@tiptap/pm/transform'
import { IMAGE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { nativeChatImageRowIds } from './native-chat-composer-image-references'
import { deletePromptPill } from './native-chat-prompt-pill-move'

// Only the order is undoable. Never keep paths, previews or a stale upload state in editor history.
export class ImageOrderStep extends Step {
  constructor(
    readonly before: string[],
    readonly after: string[]
  ) {
    super()
  }

  apply(doc: Node): StepResult {
    return StepResult.ok(doc)
  }

  invert(): ImageOrderStep {
    return new ImageOrderStep(this.after, this.before)
  }

  map(): ImageOrderStep {
    return this
  }

  toJSON() {
    return { stepType: 'nativeChatImageOrder', before: this.before, after: this.after }
  }
}

export function removePromptImages(
  state: EditorState,
  remove: (id: string) => boolean
): Transaction | null {
  const tr = state.tr
  state.doc.descendants((node, position) => {
    if (node.type.name === IMAGE_REFERENCE_NODE && remove(node.attrs.attachmentId)) {
      deletePromptPill(tr, tr.mapping.map(position))
    }
  })
  return tr.docChanged ? tr.setMeta('addToHistory', false) : null
}

/** Undo can restore a moved reference after its thumbnail is gone. Leave pre-existing chips alone. */
export function discardRemovedImageReferences(
  state: EditorState,
  before: Node,
  scopeKey: string
): Transaction | null {
  let keep: Set<string> | undefined
  return removePromptImages(state, (id) => {
    if (!keep) {
      const ids = new Set(nativeChatImageRowIds(scopeKey))
      before.descendants((node) => {
        if (node.type.name === IMAGE_REFERENCE_NODE) {
          ids.add(node.attrs.attachmentId)
        }
      })
      keep = ids
    }
    return !keep.has(id)
  })
}
