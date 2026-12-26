import { getSchema } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import type { DecorationSet } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { describe, expect, it } from 'vitest'
import { createTextDirectionPlugin } from './text-direction-decorations'

const schema = getSchema([StarterKit])

function paragraph(text: string): object {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined }
}

const doc = schema.nodeFromJSON({
  type: 'doc',
  content: [
    paragraph('Hello world'),
    { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('مورد اول')] }] },
    { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] },
    paragraph('')
  ]
})

const MIXED = 'React Vue Svelte سلام دنیا'

function paragraphNode(text: string): ProseMirrorNode {
  return schema.nodes.paragraph.create(null, schema.text(text))
}

function describeSet(set: DecorationSet | undefined): string[] {
  return (set?.find() ?? [])
    .map((deco) => `${deco.from}-${deco.to}:${String(deco.spec.dir)}`)
    .sort()
}

function freshDecorations(state: EditorState): string[] {
  const plugin = createTextDirectionPlugin()
  return describeSet(plugin.getState(EditorState.create({ doc: state.doc, plugins: [plugin] })))
}

function endOf(state: EditorState, blockIndex: number): number {
  let pos = 0
  for (let index = 0; index <= blockIndex; index += 1) {
    pos += state.doc.child(index).nodeSize
  }
  return pos - 1
}

describe('createTextDirectionPlugin', () => {
  it('keeps a bracket in its run across a mark boundary', () => {
    const bold = schema.marks.bold.create()
    const block = schema.nodes.paragraph.create(null, [
      schema.text('سلام foo('),
      schema.text('bar', [bold]),
      schema.text(') را')
    ])
    const state = EditorState.create({
      doc: schema.nodes.doc.create(null, [block]),
      plugins: [createTextDirectionPlugin()]
    })
    // Positions: "سلام " is 1-6, then foo( 6-10, bar 10-13, ) 13-14.
    expect(freshDecorations(state)).toEqual(
      expect.arrayContaining(['10-13:ltr', '13-14:ltr', '6-10:ltr'])
    )
  })

  it('keeps incremental decorations equal to a full rebuild across edits', () => {
    const plugin = createTextDirectionPlugin()
    let state = EditorState.create({ doc, plugins: [plugin] })
    const current = (): string[] => describeSet(plugin.getState(state))
    const edits: ((s: EditorState) => EditorState)[] = [
      // The English paragraph turns right to left once Persian outnumbers it.
      (s) => s.apply(s.tr.insertText(' سلام دنیا چطوری امروز', endOf(s, 0) - 1)),
      // Typing into the empty paragraph gives it a direction, with an isolated Latin run.
      (s) => s.apply(s.tr.insertText('فایل ~/.orca را ببین', endOf(s, 3) - 1)),
      // Splitting a block shifts every later decoration.
      (s) => s.apply(s.tr.setSelection(TextSelection.create(s.doc, 3)).split(3)),
      // Deleting across blocks joins them.
      (s) => s.apply(s.tr.delete(2, endOf(s, 2))),
      (s) => s.apply(s.tr.insertText('English list item now', endOf(s, 2) - 2)),
      (s) => s.apply(s.tr.insert(s.doc.content.size, paragraphNode(MIXED))),
      // Marking the English words as code removes their votes; the position map is empty.
      (s) => {
        const start = s.doc.content.size - 1 - MIXED.length
        return s.apply(
          s.tr.addMark(start, start + 'React Vue Svelte'.length, schema.marks.code.create())
        )
      }
    ]
    for (const edit of edits) {
      state = edit(state)
      expect(current()).toEqual(freshDecorations(state))
    }
    expect(current().length).toBeGreaterThan(0)
  })

  it('directs blocks by their words and keeps code left to right', () => {
    const plugin = createTextDirectionPlugin()
    const state = EditorState.create({ doc, plugins: [plugin] })
    const set = plugin.getState(state)
    const dirAt = (pos: number, node: ProseMirrorNode): string | undefined =>
      set
        ?.find(pos, pos + node.nodeSize)
        .find((deco) => deco.from === pos && deco.to === pos + node.nodeSize)?.spec.dir
    let pos = 0
    const dirs: (string | undefined)[] = []
    state.doc.forEach((node, offset) => {
      pos = offset
      dirs.push(dirAt(pos, node))
    })
    expect(dirs).toEqual(['ltr', 'rtl', 'ltr', undefined])
  })

  it('counts a word split by marks once', () => {
    const bold = schema.marks.bold.create()
    const block = schema.nodes.paragraph.create(null, [
      schema.text('سلام دنیا a'),
      schema.text('b', [bold]),
      schema.text(' c'),
      schema.text('d', [bold])
    ])
    const plugin = createTextDirectionPlugin()
    const state = EditorState.create({
      doc: schema.nodes.doc.create(null, [block]),
      plugins: [plugin]
    })
    expect(describeSet(plugin.getState(state))).toContain(`0-${block.nodeSize}:rtl`)
  })
})
