import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import {
  diffSectionHasBom,
  isEditableDiffSection,
  type DiffSection
} from '../../diff/sections/diff-section-types'
import { buildDiffEditorWhitespaceOptions } from '../../diff/monaco-view/diff-editor-whitespace-options'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { isInline, type DiffSearchEditors } from './diff-search-editors'
import type {
  DiffLayout,
  Match,
  SearchQuery,
  SectionRequest,
  SectionResult
} from './diff-search-types'

export type SearchResults = {
  sections: Map<string, SectionResult>
  failed: string[]
  limited: string[]
  pending: number
  total: number
  count: number
}

type Scan = {
  section: DiffSection
  token: number
  query: SearchQuery
  layout?: DiffLayout
  matches?: Match[]
  failed?: boolean
}

function hasSizeRestriction(section: DiffSection): boolean {
  return !!(
    section.loadOnDemand ||
    section.largeDiffRenderLimit?.limited ||
    (section.diffResult?.kind === 'binary' && section.diffResult.tooLarge)
  )
}

function startSearch(
  scans: Map<string, Scan>,
  registry: CombinedDiffSectionLoadRegistry,
  editors: DiffSearchEditors,
  query: SearchQuery,
  ignoreTrimWhitespace: boolean,
  inline: boolean,
  publish: (results: SearchResults) => void
): () => void {
  const requested = new Map<number, number>()
  const failedLoads = new Map<number, number>()
  const generation = registry.generationRef.current
  let effectiveInline = inline
  let frame = 0
  let worker: Worker | undefined
  let timeout = 0
  let active: Scan | undefined
  let queue: Scan[] = []
  let stopped = false

  function schedule(): void {
    if (!frame && !stopped) {
      frame = requestAnimationFrame(refresh)
    }
  }

  function finish(result?: SectionResult): void {
    window.clearTimeout(timeout)
    if (!active || stopped) {
      return
    }
    if (result) {
      active.layout ??= result.layout
      active.matches = result.matches
    } else {
      active.failed = true
      worker?.terminate()
      worker = undefined
    }
    active = undefined
    schedule()
    next()
  }

  function next(): void {
    if (active || stopped) {
      return
    }
    active = queue.pop()
    if (!active) {
      return
    }
    const { section, layout } = active
    const request: SectionRequest = {
      query,
      inline: effectiveInline,
      ignoreTrimWhitespace,
      layout,
      original: withoutByteOrderMark(section.originalContent),
      modified:
        !isEditableDiffSection(section) || diffSectionHasBom(section)
          ? withoutByteOrderMark(section.modifiedContent)
          : section.modifiedContent
    }
    try {
      if (!worker) {
        worker = new Worker(new URL('./diff-search.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = (event: MessageEvent<SectionResult>) => finish(event.data)
        worker.onerror = () => finish()
        worker.onmessageerror = () => finish()
      }
      // A pathological regexp can block even a worker indefinitely.
      timeout = window.setTimeout(() => finish(), 8000)
      worker.postMessage(request)
    } catch {
      // Let the next frame report this section and advance without recursing through the queue.
      queue = []
      finish()
    }
  }

  function refresh(): void {
    frame = 0
    if (stopped || generation !== registry.generationRef.current) {
      return
    }
    const mounted = editors.mounted.values().next().value
    effectiveInline = mounted ? isInline(mounted) : inline
    const results: SearchResults = {
      sections: new Map(),
      failed: [],
      limited: [],
      pending: 0,
      total: 0,
      count: 0
    }
    queue = []
    registry.sectionsRef.current.forEach((section, index) => {
      const { key, diffResult } = section
      if (query.selection && key !== query.selection.key) {
        return
      }
      results.total++
      const token = registry.sectionLoadTokensRef.current.get(index) ?? 0
      const loaded = registry.loadedIndicesRef.current.has(index) || hasUnsavedEdit(section)
      if (hasSizeRestriction(section)) {
        results.limited.push(key)
      } else if (loaded && (section.error || !diffResult)) {
        results.failed.push(key)
      } else if (!loaded || !diffResult || section.loading) {
        if (failedLoads.get(index) === token && !registry.loadingIndicesRef.current.has(index)) {
          results.failed.push(key)
          return
        }
        results.pending++
        if (
          !loaded &&
          requested.size < 3 &&
          !requested.has(index) &&
          !registry.reloadTimersRef.current.has(index)
        ) {
          requested.set(index, token)
          registry.loadSchedulerRef.current.request(index, { viewportOnly: false })
        }
      } else if (diffResult.kind === 'text') {
        let scan = scans.get(key)
        const diff = editors.mounted.get(key)
        const layout = diff && editors.layout(diff)
        if (
          !scan ||
          scan.token !== token ||
          scan.section.contentGeneration !== section.contentGeneration ||
          scan.section.originalContent !== section.originalContent ||
          scan.section.modifiedContent !== section.modifiedContent ||
          (layout &&
            layout !== scan.layout &&
            JSON.stringify(layout) !== JSON.stringify(scan.layout))
        ) {
          scan = { section, token, query, layout }
          scans.set(key, scan)
        } else if (
          scan.query !== query ||
          (scan.layout && !diff && scan.layout.inline !== effectiveInline)
        ) {
          const previous = layout ?? scan.layout
          scan = {
            section,
            token,
            query,
            layout: previous && { ...previous, inline: effectiveInline }
          }
          scans.set(key, scan)
        } else if (layout) {
          scan.layout = layout
        }
        if (scan.failed) {
          results.failed.push(key)
        } else if (scan.matches && scan.layout) {
          results.sections.set(key, { matches: scan.matches, layout: scan.layout })
          results.count += scan.matches.length
        } else {
          results.pending++
          if (scan !== active) {
            queue.push(scan)
          }
        }
      }
    })
    queue.reverse()
    next()
    publish(results)
  }

  // A stale offscreen body can be invalidated or a read retired without a React update.
  registry.onLoadChangeRef.current = (index) => {
    if (index !== undefined) {
      const token = requested.get(index)
      requested.delete(index)
      if (token !== undefined && !registry.loadedIndicesRef.current.has(index)) {
        failedLoads.set(index, token)
      }
    }
    schedule()
  }
  editors.onChange = schedule
  schedule()
  return () => {
    stopped = true
    registry.onLoadChangeRef.current = null
    editors.onChange = undefined
    cancelAnimationFrame(frame)
    window.clearTimeout(timeout)
    worker?.terminate()
  }
}

export function useDiffSearch(
  registry: CombinedDiffSectionLoadRegistry,
  editors: DiffSearchEditors,
  sections: DiffSection[],
  generation: number,
  query: SearchQuery | null,
  showWhitespace: boolean | undefined,
  sideBySide: boolean
): { results: SearchResults | undefined; clearResults: () => void } {
  const [state, setState] = useState<{
    query: SearchQuery
    generation: number
    results: SearchResults
  }>()
  const { ignoreTrimWhitespace } = buildDiffEditorWhitespaceOptions(showWhitespace)
  const scans = useRef(new Map<string, Scan>())
  const getRegistry = useEffectEvent(() => registry)
  const changes = registry.onLoadChangeRef
  useLayoutEffect(() => {
    const cache = scans.current
    return () => cache.clear()
  }, [generation, ignoreTrimWhitespace])
  useLayoutEffect(() => {
    if (!query) {
      scans.current.clear()
      return
    }
    return startSearch(
      scans.current,
      getRegistry(),
      editors,
      query,
      !!ignoreTrimWhitespace,
      !sideBySide,
      (results) => setState({ query, generation, results })
    )
  }, [editors, generation, query, ignoreTrimWhitespace, sideBySide])
  useLayoutEffect(() => {
    changes.current?.()
  }, [changes, sections])
  return {
    results:
      state && state.query === query && state.generation === generation ? state.results : undefined,
    clearResults: () => setState(undefined)
  }
}
