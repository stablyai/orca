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
    // Matching escapes first keeps `\[` from starting a label, or a rescan to the end of `source`.
    for (const [, label] of source.matchAll(/\\[\s\S]|\[((?:\\[\s\S]|[^[\]\\])+)\]/g)) {
      if (label === undefined) {
        continue
      }
      const key = normalizeReferenceLabel(label)
      const definition = definitions.get(key)
      if (definition && !used.has(key)) {
        const { href, title } = definition
        used.set(key, { label: label.trim().replace(/\s+/g, ' '), href, title })
      }
    }
  }
  return [...used.values()]
}

/** Read definitions copied with raw HTML; pasted content may hold anything in their place. */
export function parseCopiedDefinitions(
  copied: string | null,
  source: string
): UsedReferenceDefinition[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(copied ?? '[]')
  } catch {
    return []
  }
  if (!Array.isArray(parsed) || !parsed.every(isUsedDefinition)) {
    return []
  }
  const definitions = new Map(
    parsed.map((definition) => [normalizeReferenceLabel(definition.label), definition])
  )
  return findUsedDefinitions(source, definitions)
}

function isUsedDefinition(value: unknown): value is UsedReferenceDefinition {
  return (
    typeof value === 'object' &&
    value !== null &&
    'label' in value &&
    typeof value.label === 'string' &&
    'href' in value &&
    typeof value.href === 'string' &&
    // A line break would end the definition and start new Markdown.
    !/[\r\n]/.test(value.href) &&
    (!('title' in value) ||
      value.title === null ||
      (typeof value.title === 'string' && !/[\r\n][ \t]*[\r\n]/.test(value.title)))
  )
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
