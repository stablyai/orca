import type { Editor } from '@tiptap/core'
import { reopensAsShown } from '../schema/rich-markdown-paragraph'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'
import { splitSoftBreakParagraphs } from '../schema/rich-markdown-normalize'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays, type ChangeObject } from 'diff'
import { keepLoadedCodeEmphasis } from './rich-markdown-code-emphasis'
import type { DiffBudget } from '#shared/markdown/rich-markdown-source/rich-markdown-diff-budget'
import { joinsParagraphs, misplacesText } from './rich-markdown-paragraph-joins'
import {
  parse,
  readCanonicalBlocks,
  readSourceDocument,
  sourceContexts,
  type SourceBlock
} from './rich-markdown-source-blocks'
import {
  reconcileSerializedMarkdown,
  restoreMarkdownSourceEol
} from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'
import { RICH_MARKDOWN_MAX_SIZE_BYTES } from '#shared/editor/markdown/rich-markdown-size-limit'
import { toLf } from '#shared/editor/saving/editor-line-endings'

/** The separator to keep where `blocks` went away: a blank line between them must survive. */
function widestSeparator(blocks: SourceBlock[]): string {
  return (blocks.find((block) => block.separator.includes('\n\n')) ?? blocks[0]).separator
}

// The merge blocks Save: the size caps bound its parses, and the step limit bounds all its diffs together, whose cost grows with the edited lines.
const MERGE_SIZE_CAP_CODE_UNITS = 5_000
const MERGE_SIZE_CAP_LINES = 600
const MERGE_DIFF_STEP_LIMIT = 200_000

function fitsMerge(source: string): boolean {
  return (
    source.length <= MERGE_SIZE_CAP_CODE_UNITS && source.split('\n').length <= MERGE_SIZE_CAP_LINES
  )
}

/** The edited text with untouched lines as in `originalSource`, for an editor that splits soft breaks. */
export function mergeRichMarkdownSource(editor: Editor, originalSource: string): string {
  const edited = editor.getMarkdown()
  const context = sourceContexts.get(editor)
  if (!edited || !context || !fitsMerge(originalSource) || !fitsMerge(edited)) {
    return restoreMarkdownSourceEol(edited, originalSource)
  }
  try {
    const budget: DiffBudget = { steps: MERGE_DIFF_STEP_LIMIT, isShared: true }
    const unsplit = parse(editor, context, toLf(originalSource))
    const original = splitSoftBreakParagraphs(unsplit)
    keepLoadedCodeEmphasis(original)
    const baseCanonical = context.serialize(original)
    if (edited === baseCanonical) {
      return originalSource
    }
    const shown = getRichMarkdownSerializationDocument(editor)
    let reopened: ProseMirrorNode | undefined
    const proves = (candidate: string): boolean => {
      const parsed = parse(editor, context, candidate)
      const split = splitSoftBreakParagraphs(parsed)
      if (
        !split.eq(shown) &&
        !split.eq((reopened ??= splitSoftBreakParagraphs(parse(editor, context, edited))))
      ) {
        return false
      }
      return !misplacesText(originalSource, candidate) && !joinsParagraphs(unsplit, parsed)
    }
    // Blocks first: only their separators tell where a paragraph ended in the original.
    return (
      reconcileRichMarkdownBlockSource(editor, originalSource, edited, {
        original,
        baseCanonical,
        proves,
        budget
      }) ??
      reconcileSerializedMarkdown({
        originalSource,
        baseCanonical,
        edited,
        roundTrip: (candidate) => (proves(candidate) ? edited : null),
        budget
      })
    )
  } catch {
    // Keeping untouched source is best-effort; a failed merge must not block the save.
    return restoreMarkdownSourceEol(edited, originalSource)
  }
}

/** Proves each block by its round trip, or only the assembled document, so that parses do not grow with the edit. */
type BlockProof =
  | { roundTrip: (source: string) => string | null }
  | {
      original: ProseMirrorNode
      baseCanonical: string
      proves: (candidate: string) => boolean
      budget: DiffBudget
    }

type CanonicalProof = {
  canonical: string | null
  /** Null when only the assembled document is proved. */
  roundTrip: ((source: string) => string | null) | null
  budget?: DiffBudget
}

/** The edited blocks, each with as much of the source of the block it replaces as its edit leaves. */
function mergeChangedBlocks(
  changes: ChangeObject<SourceBlock[]>[],
  originals: SourceBlock[],
  readCanonical: (block: SourceBlock, index: number) => CanonicalProof
): { blocks: SourceBlock[]; canonicalSources: Map<number, string> } {
  const blocks: SourceBlock[] = []
  const canonicalSources = new Map<number, string>()
  let originalIndex = 0
  let removed: SourceBlock[] = []
  for (const [changeIndex, change] of changes.entries()) {
    if (change.added) {
      for (const [index, block] of change.value.entries()) {
        const previous = removed.length === change.count ? removed[index] : undefined
        const source = previous
          ? reconcileBlock(
              previous,
              block,
              readCanonical(previous, originalIndex - removed.length + index)
            )
          : block.source
        canonicalSources.set(blocks.length, block.source)
        const before = blocks.at(-1)
        const replaced = removed.slice(Math.min(index, removed.length - 1))
        const separator = replaced.length
          ? widestSeparator(index === change.count - 1 ? replaced : replaced.slice(0, 1))
          : before?.node.type.name === 'paragraph'
            ? before.separator
            : block.separator
        blocks.push({ ...block, source, separator })
      }
      removed = []
    } else if (change.removed) {
      removed = originals.slice(originalIndex, originalIndex + change.count)
      originalIndex += change.count
      const before = blocks.pop()
      if (before) {
        const replaced = changes[changeIndex + 1]?.added
        blocks.push(
          replaced ? before : { ...before, separator: widestSeparator([before, ...removed]) }
        )
      }
    } else {
      removed = []
      blocks.push(...originals.slice(originalIndex, originalIndex + change.count))
      originalIndex += change.count
    }
  }
  return { blocks, canonicalSources }
}

function reconcileBlock(
  previous: SourceBlock,
  block: SourceBlock,
  { canonical, roundTrip, budget }: CanonicalProof
): string {
  return canonical === null
    ? block.source
    : reconcileSerializedMarkdown({
        originalSource: previous.source,
        baseCanonical: canonical,
        edited: block.source,
        roundTrip,
        budget,
        // Rows are aligned by position, so a table can be as long as a file in this editor.
        maxLength: previous.node.type.name === 'table' ? RICH_MARKDOWN_MAX_SIZE_BYTES : undefined
      })
}

/** A loop, because `\n+$` takes quadratic time on a long run of blank lines. */
function trimOuterNewlines(text: string | null): string | null {
  let start = 0
  let end = text?.length ?? 0
  while (start < end && text?.[start] === '\n') {
    start += 1
  }
  while (end > start && text?.[end - 1] === '\n') {
    end -= 1
  }
  return text?.slice(start, end) ?? null
}

/** Reuse exact source for equal blocks, even when character-level reconciliation cannot match. */
export function reconcileRichMarkdownBlockSource(
  editor: Editor,
  originalSource: string,
  edited: string,
  proof: BlockProof
): string | null {
  const context = sourceContexts.get(editor)
  if (!context) {
    return null
  }
  try {
    const baseline =
      context.baseline?.source === originalSource
        ? context.baseline
        : readSourceDocument(
            editor,
            context,
            originalSource,
            'proves' in proof ? proof.original : undefined,
            'proves' in proof
          )
    if (!baseline) {
      return null
    }
    context.baseline = baseline
    const document = getRichMarkdownSerializationDocument(editor)
    let editAsReopened: ProseMirrorNode | undefined
    const reopenEdit = (): ProseMirrorNode => (editAsReopened ??= parse(editor, context, edited))
    const current =
      'proves' in proof
        ? readCanonicalBlocks(editor, context, edited, document)
        : (
            readSourceDocument(editor, context, edited, document) ??
            readSourceDocument(editor, context, edited, reopenEdit())
          )?.blocks
    if (!current) {
      return null
    }
    // Bound replacement-heavy diffs; ordinary single-block edits remain linear in document size.
    const changes = diffArrays(baseline.blocks, current, {
      comparator: (before, after) => before.node.eq(after.node),
      maxEditLength: 256
    })
    if (!changes) {
      return null
    }
    // The last separator ends the file, so it belongs to the document and not to its block.
    const endOfFile = baseline.blocks.at(-1)?.separator ?? ''
    const originals = baseline.blocks.map((block, index) =>
      index === baseline.blocks.length - 1 ? { ...block, separator: '' } : block
    )
    const canonicalBlocks =
      'proves' in proof
        ? readCanonicalBlocks(
            editor,
            context,
            proof.baseCanonical,
            document.copy(Fragment.from(originals.map((block) => block.node)))
          )
        : null
    const { blocks, canonicalSources } = mergeChangedBlocks(changes, originals, (block, index) => {
      // The edited block has no outer newlines; as an edit, they take a hidden table cell along.
      const roundTrip =
        'proves' in proof ? null : (source: string) => trimOuterNewlines(proof.roundTrip(source))
      return {
        canonical: canonicalBlocks?.[index].source ?? roundTrip?.(block.source) ?? null,
        roundTrip,
        budget: 'proves' in proof ? proof.budget : undefined
      }
    })
    // A moved EOF block needs a separator before the next block.
    for (let index = 0; index < blocks.length; index++) {
      const separator = index === blocks.length - 1 ? endOfFile : blocks[index].separator || '\n\n'
      if (separator !== blocks[index].separator) {
        blocks[index] = { ...blocks[index], separator }
      }
    }
    // Whitespace that a file cannot hold is lost in the canonical edit, too.
    const opensLikeEdit = (source: string): boolean => {
      const reopened = parse(editor, context, source)
      return reopensAsShown(reopened, document) || reopened.eq(reopenEdit())
    }
    let rejected: string | undefined
    // Validate the assembled document, including cross-block reference and delimiter interactions.
    const prove = (): string | null => {
      const candidate =
        baseline.leading + blocks.map((block) => block.source + block.separator).join('')
      const isProved =
        candidate !== rejected &&
        ('proves' in proof ? proof.proves(candidate) : opensLikeEdit(candidate))
      rejected = candidate
      return isProved ? candidate : null
    }
    let candidate = prove()
    if (candidate === null) {
      const originalIndices = new Map(originals.map((block, index) => [block.node, index]))
      for (let index = 0; index < blocks.length - 1; index++) {
        const originalIndex = originalIndices.get(blocks[index].node)
        const unchangedBoundary =
          originalIndex !== undefined &&
          originalIndices.get(blocks[index + 1].node) === originalIndex + 1
        if (!unchangedBoundary && !blocks[index].separator.includes('\n\n')) {
          blocks[index] = { ...blocks[index], separator: '\n\n' }
        }
      }
      candidate = prove()
    }
    if (candidate === null) {
      for (const [index, source] of canonicalSources) {
        blocks[index] = { ...blocks[index], source }
      }
      candidate = prove()
    }
    if (candidate === null) {
      return null
    }
    const result = restoreMarkdownSourceEol(candidate, originalSource)
    context.baseline = { source: result, leading: baseline.leading, blocks }
    return result
  } catch {
    return null
  }
}
