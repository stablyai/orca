import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  findTextMatchRanges,
  isTextSearchQueryTooLarge as isMarkdownPreviewSearchQueryTooLarge,
  type TextMatchOptions
} from '#shared/text-search/text-match-ranges'
import {
  createRichMarkdownVisibleTextMap,
  type RichMarkdownVisibleTextSegment
} from '../review/rich-markdown-visible-text-map'

export type RichMarkdownSearchMatch = {
  from: number
  to: number
  touchesReadOnlyAtom?: boolean
  decorationRanges?: { from: number; to: number; kind: 'inline' | 'node' }[]
}

type RichMarkdownSearchStats = { segmentVisits: number }

type RichMarkdownSearchState = {
  activeIndex: number
  decorations: DecorationSet
  query: string
}

type RichMarkdownSearchMeta = {
  activeIndex: number
  matches: RichMarkdownSearchMatch[]
  query: string
}

export const richMarkdownSearchPluginKey = new PluginKey<RichMarkdownSearchState>(
  'richMarkdownSearch'
)

export function findRichMarkdownSearchMatches(
  doc: ProseMirrorNode,
  query: string,
  options?: TextMatchOptions,
  stats?: RichMarkdownSearchStats
): RichMarkdownSearchMatch[] {
  if (!query) {
    return []
  }
  if (isMarkdownPreviewSearchQueryTooLarge(query)) {
    return []
  }

  const matches: RichMarkdownSearchMatch[] = []
  const visibleMap = createRichMarkdownVisibleTextMap(doc, 0, doc.content.size, {
    paragraphWhitespace: / {2}|\t/.test(query) ? 'soft-breaks' : 'collapse'
  })
  const ranges = findTextMatchRanges(visibleMap.text, query, { ...options, foldFinalSigma: true })
  let segmentIndex = 0
  for (const range of ranges) {
    while (
      segmentIndex < visibleMap.segments.length &&
      visibleMap.segments[segmentIndex]!.visibleTo <= range.start
    ) {
      if (stats) {
        stats.segmentVisits += 1
      }
      segmentIndex += 1
    }
    const firstSegmentIndex = segmentIndex
    let lastSegmentIndex = firstSegmentIndex - 1
    let touchesReadOnlyAtom = false
    let segmentsAreContiguous = true
    let touchesSeparator = false
    while (
      lastSegmentIndex + 1 < visibleMap.segments.length &&
      visibleMap.segments[lastSegmentIndex + 1]!.visibleFrom < range.end
    ) {
      lastSegmentIndex += 1
      if (stats) {
        stats.segmentVisits += 1
      }
      touchesReadOnlyAtom ||= visibleMap.segments[lastSegmentIndex]!.kind === 'read-only-atom'
      touchesSeparator ||= visibleMap.segments[lastSegmentIndex]!.kind === 'separator'
      const previous = visibleMap.segments[lastSegmentIndex - 1]
      const current = visibleMap.segments[lastSegmentIndex]!
      if (lastSegmentIndex > firstSegmentIndex && previous?.to !== current.from) {
        segmentsAreContiguous = false
      }
    }
    const first = visibleMap.segments[firstSegmentIndex]
    const last = visibleMap.segments[lastSegmentIndex]
    if (!first || !last || !segmentsAreContiguous || touchesSeparator) {
      continue
    }
    const from = mapSegmentStart(first, range.start)
    const to = mapSegmentEnd(last, range.end)
    matches.push(
      touchesReadOnlyAtom
        ? {
            from,
            to,
            touchesReadOnlyAtom: true,
            decorationRanges: visibleMap.segments
              .slice(firstSegmentIndex, lastSegmentIndex + 1)
              .map((segment) => ({
                from: mapSegmentStart(segment, range.start),
                to: mapSegmentEnd(segment, range.end),
                kind: segment.kind === 'text' ? ('inline' as const) : ('node' as const)
              }))
          }
        : { from, to }
    )
  }

  return matches
}

/** Where the highlighted match is now; its decoration moves with every edit and reload. */
export function activeRichMarkdownSearchMatchStart(state: EditorState): number | null {
  const active = richMarkdownSearchPluginKey
    .getState(state)
    ?.decorations.find(undefined, undefined, (spec) => spec.active === true)[0]
  return active?.from ?? null
}

function mapSegmentStart(segment: RichMarkdownVisibleTextSegment, visibleFrom: number): number {
  return segment.kind === 'text' ? mapTextSegmentOffset(segment, visibleFrom) : segment.from
}

function mapSegmentEnd(segment: RichMarkdownVisibleTextSegment, visibleTo: number): number {
  return segment.kind === 'text' ? mapTextSegmentOffset(segment, visibleTo) : segment.to
}

// A collapsed whitespace segment maps its visible end to the full source run.
function mapTextSegmentOffset(segment: RichMarkdownVisibleTextSegment, visible: number): number {
  return visible >= segment.visibleTo
    ? segment.to
    : segment.from + Math.max(0, visible - segment.visibleFrom)
}

export function createRichMarkdownSearchPlugin(): Plugin<RichMarkdownSearchState> {
  return new Plugin<RichMarkdownSearchState>({
    key: richMarkdownSearchPluginKey,
    state: {
      init: () => ({
        activeIndex: -1,
        decorations: DecorationSet.empty,
        query: ''
      }),
      apply: (tr, pluginState) => {
        const meta = tr.getMeta(richMarkdownSearchPluginKey) as RichMarkdownSearchMeta | undefined
        const query = meta?.query ?? pluginState.query
        const activeIndex = meta?.activeIndex ?? pluginState.activeIndex

        if (!query) {
          return {
            activeIndex: -1,
            decorations: DecorationSet.empty,
            query: ''
          }
        }

        // Reuse supplied matches; remap decorations during edits until React recomputes, avoiding a second full document walk.
        if (meta) {
          return {
            activeIndex,
            decorations: buildSearchDecorationsFromMatches(tr.doc, meta.matches, activeIndex),
            query
          }
        }

        if (tr.docChanged) {
          return {
            activeIndex: pluginState.activeIndex,
            decorations: pluginState.decorations.map(tr.mapping, tr.doc),
            query: pluginState.query
          }
        }

        return pluginState
      }
    },
    props: {
      decorations(state) {
        return richMarkdownSearchPluginKey.getState(state)?.decorations ?? DecorationSet.empty
      }
    }
  })
}

function buildSearchDecorationsFromMatches(
  doc: ProseMirrorNode,
  matches: RichMarkdownSearchMatch[],
  activeIndex: number
): DecorationSet {
  if (matches.length === 0) {
    return DecorationSet.empty
  }

  const decorations = matches.flatMap((match, index) =>
    (match.decorationRanges ?? [{ from: match.from, to: match.to, kind: 'inline' as const }]).map(
      (range) => {
        const attrs = {
          class: 'rich-markdown-search-match',
          'data-active': index === activeIndex ? 'true' : undefined
        }
        const spec = { active: index === activeIndex }
        return range.kind === 'node'
          ? Decoration.node(range.from, range.to, attrs, spec)
          : Decoration.inline(range.from, range.to, attrs, spec)
      }
    )
  )

  return DecorationSet.create(doc, decorations)
}
