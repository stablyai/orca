import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node } from '@tiptap/pm/model'
import type { AttachmentInsertion } from './native-chat-composer-input'
import { fileReferenceContent } from './native-chat-prompt-document'
import { insertPromptPills } from './native-chat-prompt-pill-move'
import {
  attachmentOrder,
  attachmentPointsTouch,
  type AttachmentPoint
} from './native-chat-prompt-text-position'

export function insertNativeChatPromptAttachments(
  editor: Editor,
  point: AttachmentPoint,
  paths: readonly string[],
  placements: readonly AttachmentInsertion[],
  inlinePosition: (position: number) => number,
  staged = false
): boolean {
  if (!placements.every((p) => p.active())) {
    return false
  }
  const { tr } = editor.state
  const points = placements.map((p) => p.point)
  // Neighbouring files go in as one step: every step maps every pending point.
  const runs: { last: AttachmentPoint; nodes: Node[] }[] = []
  for (const [i, path] of paths.entries()) {
    const at = points[i] ?? point
    let run = runs.at(-1)
    if (!run || !attachmentPointsTouch(run.last, at)) {
      run = { last: at, nodes: [] }
      runs.push(run)
    }
    run.last = at
    run.nodes.push(editor.schema.nodeFromJSON(fileReferenceContent(path, staged)))
  }
  // Insert right to left so every point still addresses the original document.
  runs.reverse()
  for (const { last, nodes } of runs) {
    insertPromptPills(tr, inlinePosition(last.position), nodes)
  }
  // Close both sides of this undo group without a second dispatch.
  editor.view.dispatch(
    closeHistory(
      tr.setMeta(
        attachmentOrder,
        runs.map(({ last }) => last)
      )
    ).setTime(0)
  )
  return true
}
