import type { ResolvedPos } from '@tiptap/pm/model'
import { cellAround } from '@tiptap/pm/tables'

/** Code keeps every character, and a table cell cannot hold blocks. */
export function takesOnlyPastedText($from: ResolvedPos): boolean {
  return (
    $from.parent.type.spec.code === true ||
    cellAround($from) !== null ||
    $from.marks().some((mark) => mark.type.spec.code)
  )
}
