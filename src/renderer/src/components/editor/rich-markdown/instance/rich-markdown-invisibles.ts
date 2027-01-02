import { useEffect } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const richMarkdownInvisiblesPluginKey = new PluginKey<DecorationSet>('richMarkdownInvisibles')

// Source line break, tab, no-break space, then the zero-width characters.
const INVISIBLE_CHARACTER = /[\n\t\u00a0\u200b-\u200d\u2060\ufeff]/g

function invisibleCharacterKind(character: string): string {
  if (character === '\n') {
    return 'soft-break'
  }
  if (character === '\t') {
    return 'tab'
  }
  return character === '\u00a0' ? 'nbsp' : 'zero-width'
}

function createHardBreakMarker(): HTMLElement {
  const marker = document.createElement('span')
  marker.className = 'rich-markdown-invisible-hard-break'
  marker.setAttribute('aria-hidden', 'true')
  marker.textContent = '↵'
  return marker
}

function collectTextblockInvisibles(node: ProseMirrorNode, pos: number, out: Decoration[]): void {
  // Code blocks already show their line breaks and tabs as written.
  if (node.type.spec.code) {
    return
  }
  node.forEach((child, offset) => {
    const start = pos + 1 + offset
    if (child.type.name === 'hardBreak') {
      out.push(Decoration.widget(start, createHardBreakMarker, { side: -1, marks: [] }))
      return
    }
    for (const match of child.text?.matchAll(INVISIBLE_CHARACTER) ?? []) {
      const kind = invisibleCharacterKind(match[0])
      out.push(
        Decoration.inline(start + match.index, start + match.index + 1, {
          class: `rich-markdown-invisible rich-markdown-invisible-${kind}`
        })
      )
    }
  })
}

function createInvisibleDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true
    }
    collectTextblockInvisibles(node, pos, decorations)
    return false
  })
  return DecorationSet.create(doc, decorations)
}

// Why: rescanning the whole note on every keystroke is wasted work; only the edited blocks can have changed.
function refreshChangedTextblocks(tr: Transaction, mapped: DecorationSet): DecorationSet {
  const { doc } = tr
  const seen = new Set<number>()
  const stale: Decoration[] = []
  const fresh: Decoration[] = []
  tr.mapping.maps.forEach((stepMap, stepIndex) => {
    const rest = tr.mapping.slice(stepIndex + 1)
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, rest.map(newStart, -1) - 1)
      const to = Math.min(doc.content.size, rest.map(newEnd, 1) + 1)
      doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) {
          return true
        }
        if (!seen.has(pos)) {
          seen.add(pos)
          stale.push(...mapped.find(pos, pos + node.nodeSize))
          collectTextblockInvisibles(node, pos, fresh)
        }
        return false
      })
    })
  })
  const kept = stale.length === 0 ? mapped : mapped.remove(stale)
  return fresh.length === 0 ? kept : kept.add(doc, fresh)
}

export function createRichMarkdownInvisiblesPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: richMarkdownInvisiblesPluginKey,
    state: {
      init: (_config, state) => createInvisibleDecorations(state.doc),
      apply: (tr, decorations) =>
        tr.docChanged
          ? refreshChangedTextblocks(tr, decorations.map(tr.mapping, tr.doc))
          : decorations
    },
    props: {
      decorations(state) {
        return richMarkdownInvisiblesPluginKey.getState(state) ?? DecorationSet.empty
      }
    }
  })
}

/** Marks line breaks and other characters that have no glyph, while the setting is on. */
export function useRichMarkdownInvisibles(editor: Editor | null): void {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.richMarkdownShowInvisibles ?? false
  )
  useEffect(() => {
    if (!editor || !enabled) {
      return
    }
    editor.registerPlugin(createRichMarkdownInvisiblesPlugin())
    return () => {
      editor.unregisterPlugin(richMarkdownInvisiblesPluginKey)
    }
  }, [editor, enabled])
}
