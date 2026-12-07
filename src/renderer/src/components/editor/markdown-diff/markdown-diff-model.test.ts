import type { Element, Nodes, Root } from 'hast'
import { describe, expect, it } from 'vitest'
import { buildMarkdownDiffDocument } from './markdown-diff-model'

function collectElements(
  node: Nodes,
  predicate: (el: Element) => boolean,
  out: Element[] = []
): Element[] {
  if (node.type === 'element') {
    if (predicate(node)) {
      out.push(node)
    }
    for (const child of node.children) {
      collectElements(child, predicate, out)
    }
  } else if (node.type === 'root') {
    for (const child of node.children) {
      collectElements(child, predicate, out)
    }
  }
  return out
}

function extractText(node: Nodes): string {
  if (node.type === 'text') {
    return node.value
  }
  if ('children' in node) {
    return node.children.map(extractText).join('')
  }
  return ''
}

function hasClass(el: Element, className: string): boolean {
  const raw = el.properties.className
  if (Array.isArray(raw)) {
    return raw.map(String).includes(className)
  }
  return raw !== undefined && raw !== null && String(raw).split(/\s+/).includes(className)
}

function inlineHighlights(tree: Root, className: string): string[] {
  return collectElements(tree, (el) => hasClass(el, className)).map(extractText)
}

describe('buildMarkdownDiffDocument', () => {
  it('aligns unchanged, inserted, modified, and removed blocks while highlighting changed words', () => {
    const original = [
      '# Release Notes',
      '',
      'Orca runs builds on macOS only.',
      '',
      'Legacy section to drop.'
    ].join('\n')

    const modified = [
      '# Release Notes',
      '',
      '> [!NOTE]',
      '> New callout added above the summary.',
      '',
      'Orca runs builds on macOS, Linux, and Windows.'
    ].join('\n')

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    expect(doc.rows.map((r) => r.kind)).toEqual(['unchanged', 'added', 'modified', 'removed'])
    expect(doc.addedCount).toBe(1)
    expect(doc.modifiedCount).toBe(1)
    expect(doc.removedCount).toBe(1)
    expect(doc.changedRowIds).toHaveLength(3)

    const modifiedRow = doc.rows[2]
    expect(modifiedRow.left).not.toBeNull()
    expect(modifiedRow.right).not.toBeNull()
    if (!modifiedRow.left || !modifiedRow.right) {
      return
    }

    expect(inlineHighlights(modifiedRow.left.tree, 'markdown-diff-inline-removed')).toEqual([
      'only'
    ])
    expect(inlineHighlights(modifiedRow.right.tree, 'markdown-diff-inline-added')).toEqual([
      ',',
      'Linux, and Windows'
    ])
  })

  it('detects semantic link URL and heading level changes even when visible text is identical', () => {
    const original = ['## Guide', '', 'Read the [docs](https://example.com/v1).'].join('\n')
    const modified = ['### Guide', '', 'Read the [docs](https://example.com/v2).'].join('\n')

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    expect(doc.rows.map((r) => r.kind)).toEqual(['modified', 'modified'])
    expect(doc.modifiedCount).toBe(2)
  })

  it('does not flag later identical headings when an earlier duplicate heading shifts slug ids', () => {
    const original = ['# Intro', '', '## Setup'].join('\n')
    const modified = ['# Intro', '', '## Setup', '', '## Setup'].join('\n')

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    expect(doc.rows.map((r) => r.kind)).toEqual(['unchanged', 'unchanged', 'added'])
    expect(doc.addedCount).toBe(1)
    expect(doc.modifiedCount).toBe(0)
  })

  it('preserves rehype-sanitize XSS stripping across both diff sides', () => {
    const original = 'Safe <script>alert(1)</script> [bad](javascript:alert(1))'
    const modified =
      'Updated <img src="x" onerror="alert(2)"> <iframe src="https://evil.test"></iframe>'

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    const row = doc.rows[0]
    expect(row.left).not.toBeNull()
    expect(row.right).not.toBeNull()
    if (!row.left || !row.right) {
      return
    }

    const dangerousLeft = collectElements(
      row.left.tree,
      (el) => el.tagName === 'script' || String(el.properties.href ?? '').startsWith('javascript:')
    )
    const dangerousRight = collectElements(
      row.right.tree,
      (el) => el.tagName === 'iframe' || 'onError' in el.properties || 'onerror' in el.properties
    )
    expect(dangerousLeft).toEqual([])
    expect(dangerousRight).toEqual([])
  })

  it('skips inline span injection inside Mermaid code blocks so diagram source stays intact', () => {
    const original = ['```mermaid', 'graph TD', '  A --> B', '```'].join('\n')
    const modified = ['```mermaid', 'graph TD', '  A --> C', '```'].join('\n')

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    expect(doc.rows.map((r) => r.kind)).toEqual(['modified'])
    const row = doc.rows[0]
    expect(row.left && inlineHighlights(row.left.tree, 'markdown-diff-inline-removed')).toEqual([])
    expect(row.right && inlineHighlights(row.right.tree, 'markdown-diff-inline-added')).toEqual([])
  })

  it('highlights changed table cells and list items without injecting spans into structural containers', () => {
    const original = [
      '| Platform | Status |',
      '| --- | --- |',
      '| macOS | Ready |',
      '| Linux | Pending |'
    ].join('\n')
    const modified = [
      '| Platform | Status |',
      '| --- | --- |',
      '| macOS | Ready |',
      '| Linux | Ready |',
      '| Windows | Ready |'
    ].join('\n')

    const doc = buildMarkdownDiffDocument(original, modified)
    expect(doc.ok).toBe(true)
    if (!doc.ok) {
      return
    }

    expect(doc.rows.map((r) => r.kind)).toEqual(['modified'])
    const row = doc.rows[0]
    expect(row.left).not.toBeNull()
    expect(row.right).not.toBeNull()
    if (!row.left || !row.right) {
      return
    }

    const forbiddenParents = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'ul', 'ol'])
    for (const tree of [row.left.tree, row.right.tree]) {
      const invalid = collectElements(
        tree,
        (el) =>
          forbiddenParents.has(el.tagName) &&
          el.children.some((child) => child.type === 'element' && child.tagName === 'span')
      )
      expect(invalid).toEqual([])
    }
    expect(inlineHighlights(row.left.tree, 'markdown-diff-inline-removed')).toEqual(['Pending'])
    expect(inlineHighlights(row.right.tree, 'markdown-diff-inline-added')).toContain('Windows')
  })

  it('tracks frontmatter edits and empty-side states for newly added or deleted files', () => {
    const addedDoc = buildMarkdownDiffDocument('', '---\ntitle: Hello\n---\n\nBody text.')
    expect(addedDoc.ok).toBe(true)
    if (addedDoc.ok) {
      expect(addedDoc.hasOriginalContent).toBe(false)
      expect(addedDoc.hasModifiedContent).toBe(true)
      expect(addedDoc.frontMatter).toEqual({
        kind: 'added',
        original: null,
        modified: 'title: Hello'
      })
      expect(addedDoc.rows.map((r) => r.kind)).toEqual(['added'])
      expect(addedDoc.addedCount).toBe(2)
    }

    const deletedDoc = buildMarkdownDiffDocument('# Removed Doc\n\nGoodbye.', '')
    expect(deletedDoc.ok).toBe(true)
    if (deletedDoc.ok) {
      expect(deletedDoc.hasOriginalContent).toBe(true)
      expect(deletedDoc.hasModifiedContent).toBe(false)
      expect(deletedDoc.rows.map((r) => r.kind)).toEqual(['removed', 'removed'])
      expect(deletedDoc.removedCount).toBe(2)
    }
  })
})
