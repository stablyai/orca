import { Lexer } from 'marked'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { encodeMarkdownLinkDestination } from '../../markdown/source-scanning/markdown-link-destination'

type ReferenceTarget = { href: string; title?: string | null }
export type UsedReferenceDefinition = ReferenceTarget & { label: string }

export function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The definitions that references in `source`, kept as written, need to stay links. */
export function findUsedDefinitions(
  source: string,
  definitions: ReadonlyMap<string, ReferenceTarget>
): UsedReferenceDefinition[] {
  const used = new Map<string, UsedReferenceDefinition>()
  if (definitions.size > 0) {
    for (const { 0: raw, 1: label, index } of source.matchAll(/\[((?:\\[\s\S]|[^[\]\\])+)\]/g)) {
      const key = normalizeReferenceLabel(label)
      const definition = definitions.get(key)
      // In `[a][b](c)` the label `b` is a reference and `(c)` is text.
      const isInlineLink = (): boolean =>
        source[index + raw.length] === '(' &&
        source[index - 1] !== ']' &&
        Lexer.rules.inline.gfm.link.test(source.slice(index))
      if (definition && !used.has(key) && !isInlineLink()) {
        const { href, title } = definition
        used.set(key, { label: label.trim().replace(/\s+/g, ' '), href, title })
      }
    }
  }
  return [...used.values()]
}

/** Saving drops link definitions; write each one that raw HTML still refers to once, at the end. */
export function appendUsedDefinitions(markdown: string, document: ProseMirrorNode): string {
  const used = new Map<string, UsedReferenceDefinition>()
  document.descendants((node) => {
    const definitions: UsedReferenceDefinition[] = node.attrs.definitions ?? []
    for (const definition of definitions) {
      const key = normalizeReferenceLabel(definition.label)
      if (!used.has(key)) {
        used.set(key, definition)
      }
    }
    return !node.isTextblock
  })
  if (used.size === 0) {
    return markdown
  }
  const lines = Array.from(used.values(), ({ label, href, title }) => {
    const suffix = title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : ''
    return `[${label}]: ${encodeMarkdownLinkDestination(href) || '<>'}${suffix}`
  })
  const gap = markdown.endsWith('\n\n') ? '' : markdown.endsWith('\n') ? '\n' : '\n\n'
  return markdown + gap + lines.join('\n')
}
