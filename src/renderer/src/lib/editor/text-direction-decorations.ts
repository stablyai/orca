import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  type Step
} from '@tiptap/pm/transform'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  LTR_RUN_BREAK,
  TextDirectionTally,
  ltrRunRanges,
  type TextDirection
} from '../../../../shared/text-direction/text-direction'

/** Containers laid out in the direction of their own text, so list markers, quote borders and
 *  table columns sit on the reading side. Textblocks always get a direction. */
const DIRECTED_CONTAINERS = new Set([
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'blockquote',
  'details',
  'table',
  'tableCell',
  'tableHeader'
])
const LIST_ITEMS = new Set(['listItem', 'taskItem'])
const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])
const LTR_ATTRS = { dir: 'ltr' }
const LTR_SPEC = { dir: 'ltr' }
// Embedded rather than isolated (see main.css) so pieces split by marks stay one run.
const RUN_ATTRS = { dir: 'ltr', 'data-bidi-run': '' }

// Nodes are immutable and shared between documents, so unchanged blocks keep their result.
const directionCache = new WeakMap<ProseMirrorNode, TextDirection | null>()

function isCode(node: ProseMirrorNode): boolean {
  return node.isText && node.marks.some((mark) => mark.type.spec.code)
}

/** A textblock's words joined, so a word split by marks, such as `ab**cd**`, votes once. */
function textblockVoteText(block: ProseMirrorNode): string {
  let text = ''
  block.forEach((child) => {
    text += child.isText && !isCode(child) ? (child.text ?? '') : ' '
  })
  return text
}

function tallyNode(node: ProseMirrorNode, tally: TextDirectionTally, skipLists: boolean): void {
  if (node.type.spec.code) {
    return
  }
  if (node.isTextblock) {
    tally.add(textblockVoteText(node))
    return
  }
  node.forEach((child) => {
    if (!(skipLists && LISTS.has(child.type.name))) {
      tallyNode(child, tally, false)
    }
  })
}

function nodeDirection(node: ProseMirrorNode): TextDirection | null {
  const cached = directionCache.get(node)
  if (cached !== undefined) {
    return cached
  }
  const tally = new TextDirectionTally()
  // A list item's own words decide its side; a nested list decides its own.
  tallyNode(node, tally, LIST_ITEMS.has(node.type.name))
  const direction = tally.result()
  directionCache.set(node, direction)
  return direction
}

function addTextblockRuns(out: Decoration[], block: ProseMirrorNode, contentPos: number): void {
  // Runs are found over the joined text so `foo(**bar**)` stays one run across the mark.
  const slots: { from: number; start: number; length: number }[] = []
  let joined = ''
  block.forEach((child, offset) => {
    const from = contentPos + offset
    if (!child.isText || isCode(child)) {
      if (child.isText) {
        out.push(Decoration.inline(from, from + child.nodeSize, RUN_ATTRS, LTR_SPEC))
      }
      joined += LTR_RUN_BREAK
      return
    }
    const text = child.text ?? ''
    slots.push({ from, start: joined.length, length: text.length })
    joined += text
  })
  let slot = 0
  for (const [runStart, runEnd] of ltrRunRanges(joined)) {
    while (slot < slots.length && slots[slot].start + slots[slot].length <= runStart) {
      slot += 1
    }
    for (let i = slot; i < slots.length && slots[i].start < runEnd; i += 1) {
      const { from, start, length } = slots[i]
      const lo = Math.max(runStart, start)
      const hi = Math.min(runEnd, start + length)
      if (lo < hi) {
        out.push(Decoration.inline(from + lo - start, from + hi - start, RUN_ATTRS, LTR_SPEC))
      }
    }
  }
}

function addDecorations(out: Decoration[], node: ProseMirrorNode, pos: number): void {
  if (node.type.spec.code) {
    out.push(Decoration.node(pos, pos + node.nodeSize, LTR_ATTRS, LTR_SPEC))
    return
  }
  if (node.isTextblock) {
    const direction = nodeDirection(node)
    if (direction) {
      out.push(Decoration.node(pos, pos + node.nodeSize, { dir: direction }, { dir: direction }))
      if (direction === 'rtl') {
        // Inside right-to-left text, `~/.orca` or `Node.js 22` keeps its own order.
        addTextblockRuns(out, node, pos + 1)
      }
    }
    return
  }
  if (DIRECTED_CONTAINERS.has(node.type.name)) {
    const direction = nodeDirection(node)
    if (direction) {
      out.push(Decoration.node(pos, pos + node.nodeSize, { dir: direction }, { dir: direction }))
    }
  }
  if (!node.isLeaf) {
    node.forEach((child, offset) => addDecorations(out, child, pos + 1 + offset))
  }
}

function decorateRange(doc: ProseMirrorNode, from: number, to: number): Decoration[] {
  const out: Decoration[] = []
  doc.forEach((child, offset) => {
    if (offset >= from && offset + child.nodeSize <= to) {
      addDecorations(out, child, offset)
    }
  })
  return out
}

function unmappedStepRange(step: Step): [number, number] | null {
  if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
    return [step.from, step.to]
  }
  if (
    step instanceof AttrStep ||
    step instanceof AddNodeMarkStep ||
    step instanceof RemoveNodeMarkStep
  ) {
    return [step.pos, step.pos + 1]
  }
  return null
}

/** The span of the new document's top-level blocks a transaction touched, or null. */
function changedTopLevelRange(tr: Transaction): [number, number] | null {
  let from = Infinity
  let to = -Infinity
  tr.steps.forEach((step, index) => {
    const after = tr.mapping.slice(index + 1)
    const include = (start: number, end: number): void => {
      from = Math.min(from, after.map(start, -1))
      to = Math.max(to, after.map(end, 1))
    }
    step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => include(newStart, newEnd))
    // Mark and attribute steps leave positions unchanged, so their maps are empty.
    const range = unmappedStepRange(step)
    if (range) {
      include(range[0], range[1])
    }
  })
  if (from > to) {
    return null
  }
  let start = from
  let end = to
  tr.doc.forEach((child, offset) => {
    const childEnd = offset + child.nodeSize
    if (childEnd >= from && offset <= to) {
      start = Math.min(start, offset)
      end = Math.max(end, childEnd)
    }
  })
  return [start, end]
}

function applyTransaction(tr: Transaction, set: DecorationSet): DecorationSet {
  if (!tr.docChanged) {
    return set
  }
  const mapped = set.map(tr.mapping, tr.doc)
  const range = changedTopLevelRange(tr)
  if (!range) {
    return mapped
  }
  const [start, end] = range
  const stale = mapped.find(start, end).filter((deco) => deco.from >= start && deco.to <= end)
  return mapped.remove(stale).add(tr.doc, decorateRange(tr.doc, start, end))
}

const key = new PluginKey<DecorationSet>('textDirectionDecorations')

export function createTextDirectionPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_config, state) =>
        DecorationSet.create(state.doc, decorateRange(state.doc, 0, state.doc.content.size)),
      apply: (tr, set) => applyTransaction(tr, set)
    },
    props: {
      decorations: (state) => key.getState(state)
    }
  })
}

/**
 * Lays each block out in the direction of its own words without touching the schema or the
 * saved markdown: Persian, Arabic and Hebrew paragraphs, list items, quotes and table cells read
 * right to left beside English ones, and code stays left to right.
 */
export const TextDirectionDecorations = Extension.create({
  name: 'textDirectionDecorations',
  addProseMirrorPlugins() {
    return [createTextDirectionPlugin()]
  }
})
