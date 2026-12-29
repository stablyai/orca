import { ReplaceStep } from '@tiptap/pm/transform'
import type { Node } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { promptTextOffset, promptTextPosition } from './native-chat-prompt-document'

export const attachmentOrder = 'nativeChatAttachmentOrder'
export type AttachmentPoint = {
  position: number
  order: number
  index: number
  besideText?: boolean
}

/** Whether `next` comes straight after `point`, so no pending attachment belongs between them:
 *  neighbours in one gesture, or gestures captured one after the other. */
export function attachmentPointsTouch(point: AttachmentPoint, next: AttachmentPoint): boolean {
  if (point === next) {
    return true
  }
  if (point.position !== next.position) {
    return false
  }
  return point.order === next.order
    ? point.index + 1 === next.index
    : point.order + 1 === next.order && point.index === Infinity && next.index === Infinity
}

type Picker = { position: number; changed: (offset: number | null) => void }

export function createPromptTextPositionTracking() {
  const positions = new Set<Picker | AttachmentPoint>()
  // History restores the same immutable atoms without the original transaction metadata.
  const restoredOrder = new WeakMap<Node, AttachmentPoint>()
  let order = 0
  return {
    clear: () => positions.clear(),
    capture(position: number, gesture = ++order, index = Infinity) {
      const point = { position, order: gesture, index }
      positions.add(point)
      return { point, active: () => positions.has(point), dispose: () => positions.delete(point) }
    },
    track(doc: Node, offset: number, changed: (offset: number | null) => void): () => void {
      const entry = { position: promptTextPosition(doc, offset), changed }
      positions.add(entry)
      return () => positions.delete(entry)
    },
    apply(transactions: readonly Transaction[]): void {
      if (positions.size === 0) {
        return
      }
      const doc = transactions.at(-1)?.doc
      if (!doc || !transactions.some((transaction) => transaction.docChanged)) {
        return
      }
      for (const tr of transactions) {
        const insertions: AttachmentPoint[] | undefined = tr.getMeta(attachmentOrder)
        for (const [i, map] of tr.mapping.maps.entries()) {
          const step = tr.steps[i]
          const content = step instanceof ReplaceStep ? step.slice.content : null
          const atom = content?.firstChild?.isText ? content.maybeChild(1) : content?.firstChild
          let at = insertions?.[i]
          if (atom?.isAtom && !atom.isText) {
            if (at) {
              // Undoing a deletion can bring back any one of the step's atoms.
              for (const node of content?.content ?? []) {
                if (node.isAtom && !node.isText) {
                  restoredOrder.set(node, at)
                }
              }
            } else {
              at = restoredOrder.get(atom)
            }
          }
          for (const entry of positions) {
            if (!('order' in entry)) {
              continue
            }
            const follows =
              at && (at.order < entry.order || (at.order === entry.order && at.index < entry.index))
            entry.position = map.mapResult(entry.position, follows || entry.besideText ? 1 : -1).pos
          }
        }
      }
      for (const entry of positions) {
        if (!('changed' in entry)) {
          continue
        }
        let deleted = false
        for (const transaction of transactions) {
          const mapped = transaction.mapping.mapResult(entry.position, 1)
          entry.position = mapped.pos
          if (mapped.deleted) {
            deleted = true
            positions.delete(entry)
            break
          }
        }
        entry.changed(deleted ? null : promptTextOffset(doc, entry.position))
      }
    }
  }
}
