import { diffArrays } from 'diff'
import type { Root } from 'hast'
import {
  parseMarkdownPreviewDocument,
  renderMarkdownPreviewBlock
} from '../markdown-preview/document-worker/markdown-preview-document-tree'
import { extractFrontMatter } from '../markdown/source-scanning/markdown-frontmatter'
import {
  alignChangedMarkdownHunk,
  toParsedMarkdownDiffBlocks,
  type ParsedMarkdownDiffBlock
} from './markdown-diff-align'
import { annotateInlineDiffTrees } from './markdown-diff-inline-highlight'

export { fingerprintMarkdownBlock } from './markdown-diff-align'

export type MarkdownDiffRowKind = 'unchanged' | 'added' | 'removed' | 'modified'

export type MarkdownDiffRenderedSide = {
  tree: Root
  oversized: boolean
}

export type MarkdownDiffRow = {
  id: string
  kind: MarkdownDiffRowKind
  left: MarkdownDiffRenderedSide | null
  right: MarkdownDiffRenderedSide | null
}

export type MarkdownFrontMatterDiff = {
  kind: MarkdownDiffRowKind
  original: string | null
  modified: string | null
}

export type MarkdownDiffDocument =
  | {
      ok: true
      rows: MarkdownDiffRow[]
      frontMatter: MarkdownFrontMatterDiff | null
      addedCount: number
      removedCount: number
      modifiedCount: number
      changedRowIds: string[]
      hasOriginalContent: boolean
      hasModifiedContent: boolean
    }
  | {
      ok: false
      reason: 'complexity-limit'
    }

function renderSide(block: ParsedMarkdownDiffBlock): MarkdownDiffRenderedSide {
  const rendered = renderMarkdownPreviewBlock(block.node, block.index)
  return { tree: rendered.tree, oversized: rendered.oversized }
}

function makeModifiedRow(
  id: string,
  leftBlock: ParsedMarkdownDiffBlock,
  rightBlock: ParsedMarkdownDiffBlock
): MarkdownDiffRow {
  const left = renderSide(leftBlock)
  const right = renderSide(rightBlock)
  if (!left.oversized && !right.oversized) {
    annotateInlineDiffTrees(left.tree, right.tree)
  }
  return { id, kind: 'modified', left, right }
}

const BLOCK_DIFF_MAX_EDIT_LENGTH = 400
const BLOCK_DIFF_TIMEOUT_MS = 100

/** Strip front-matter delimiters without trimming body indentation so YAML structure diffs remain visible. */
function extractFrontMatterBody(raw: string): string {
  return raw
    .replace(/^\uFEFF?(?:---|\+\+\+)\r?\n/, '')
    .replace(/(?:\r?\n)?(?:---|\+\+\+)\r?\n?$/, '')
    .replace(/\r\n/g, '\n')
}

function buildFrontMatterDiff(
  originalContent: string,
  modifiedContent: string
): MarkdownFrontMatterDiff | null {
  const origRaw = extractFrontMatter(originalContent)
  const modRaw = extractFrontMatter(modifiedContent)
  if (!origRaw && !modRaw) {
    return null
  }
  const origInner = origRaw ? extractFrontMatterBody(origRaw.raw) : null
  const modInner = modRaw ? extractFrontMatterBody(modRaw.raw) : null
  if (origInner !== null && modInner !== null) {
    return {
      kind: origInner === modInner ? 'unchanged' : 'modified',
      original: origInner,
      modified: modInner
    }
  }
  if (origInner !== null) {
    return { kind: 'removed', original: origInner, modified: null }
  }
  return { kind: 'added', original: null, modified: modInner }
}

export function buildMarkdownDiffDocument(
  originalContent: string,
  modifiedContent: string
): MarkdownDiffDocument {
  let origBlocks: ParsedMarkdownDiffBlock[]
  let modBlocks: ParsedMarkdownDiffBlock[]
  try {
    const origParsed = parseMarkdownPreviewDocument(originalContent)
    const modParsed = parseMarkdownPreviewDocument(modifiedContent)
    origBlocks = toParsedMarkdownDiffBlocks(origParsed.tree.children)
    modBlocks = toParsedMarkdownDiffBlocks(modParsed.tree.children)
  } catch {
    return { ok: false, reason: 'complexity-limit' }
  }

  const diffParts =
    origBlocks.length === 0
      ? modBlocks.length > 0
        ? [
            {
              value: modBlocks.map((b) => b.fingerprint),
              added: true,
              removed: false,
              count: modBlocks.length
            }
          ]
        : []
      : modBlocks.length === 0
        ? [
            {
              value: origBlocks.map((b) => b.fingerprint),
              added: false,
              removed: true,
              count: origBlocks.length
            }
          ]
        : diffArrays(
            origBlocks.map((b) => b.fingerprint),
            modBlocks.map((b) => b.fingerprint),
            { maxEditLength: BLOCK_DIFF_MAX_EDIT_LENGTH, timeout: BLOCK_DIFF_TIMEOUT_MS }
          )

  if (!diffParts) {
    return { ok: false, reason: 'complexity-limit' }
  }

  const rows: MarkdownDiffRow[] = []
  let rowSeq = 0
  const nextRowId = (): string => `md-diff-row-${rowSeq++}`
  let origCursor = 0
  let modCursor = 0

  for (let i = 0; i < diffParts.length; i++) {
    const part = diffParts[i]
    const count = part.count ?? part.value.length

    if (part.removed) {
      const removedSlice = origBlocks.slice(origCursor, origCursor + count)
      origCursor += count
      const nextPart = diffParts[i + 1]
      if (nextPart?.added) {
        const addedCount = nextPart.count ?? nextPart.value.length
        const addedSlice = modBlocks.slice(modCursor, modCursor + addedCount)
        modCursor += addedCount
        i += 1
        for (const entry of alignChangedMarkdownHunk(removedSlice, addedSlice)) {
          if (entry.kind === 'modified') {
            rows.push(makeModifiedRow(nextRowId(), entry.left, entry.right))
          } else if (entry.kind === 'removed') {
            rows.push({
              id: nextRowId(),
              kind: 'removed',
              left: renderSide(entry.left),
              right: null
            })
          } else {
            rows.push({
              id: nextRowId(),
              kind: 'added',
              left: null,
              right: renderSide(entry.right)
            })
          }
        }
      } else {
        for (const block of removedSlice) {
          rows.push({ id: nextRowId(), kind: 'removed', left: renderSide(block), right: null })
        }
      }
      continue
    }

    if (part.added) {
      const addedSlice = modBlocks.slice(modCursor, modCursor + count)
      modCursor += count
      for (const block of addedSlice) {
        rows.push({ id: nextRowId(), kind: 'added', left: null, right: renderSide(block) })
      }
      continue
    }

    for (let k = 0; k < count; k++) {
      const leftBlock = origBlocks[origCursor++]
      modCursor += 1
      const rendered = renderSide(leftBlock)
      rows.push({ id: nextRowId(), kind: 'unchanged', left: rendered, right: rendered })
    }
  }

  const frontMatter = buildFrontMatterDiff(originalContent, modifiedContent)
  let addedCount = frontMatter?.kind === 'added' ? 1 : 0
  let removedCount = frontMatter?.kind === 'removed' ? 1 : 0
  let modifiedCount = frontMatter?.kind === 'modified' ? 1 : 0
  const changedRowIds: string[] = []
  if (frontMatter && frontMatter.kind !== 'unchanged') {
    changedRowIds.push('md-diff-frontmatter')
  }

  for (const row of rows) {
    if (row.kind === 'added') {
      addedCount += 1
      changedRowIds.push(row.id)
    } else if (row.kind === 'removed') {
      removedCount += 1
      changedRowIds.push(row.id)
    } else if (row.kind === 'modified') {
      modifiedCount += 1
      changedRowIds.push(row.id)
    }
  }

  return {
    ok: true,
    rows,
    frontMatter,
    addedCount,
    removedCount,
    modifiedCount,
    changedRowIds,
    hasOriginalContent:
      origBlocks.length > 0 || (frontMatter !== null && frontMatter.original !== null),
    hasModifiedContent:
      modBlocks.length > 0 || (frontMatter !== null && frontMatter.modified !== null)
  }
}
