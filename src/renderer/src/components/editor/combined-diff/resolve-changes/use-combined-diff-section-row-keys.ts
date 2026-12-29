import { useLayoutEffect, useMemo, useRef } from 'react'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'

export type CombinedDiffSectionRowKeys = {
  baselineReloads: readonly number[]
  allSectionsCollapsed: boolean
  /** Virtualizer item key per section index, pre-built so `getItemKey` is an array read. */
  rowKeys: readonly string[]
  /** Constant-size restore token that changes with row keys or refreshed content, avoiding full key joins per load. */
  structureRevision: number
}

type CombinedDiffSectionRowKeyCache = {
  collapsedCount: number
  generation: number
  sections: readonly DiffSection[]
  value: CombinedDiffSectionRowKeys
}

export function buildCombinedDiffSectionRowKey(section: DiffSection, generation: number): string {
  // Content refreshes remount the Monaco body, leaving the row’s draft owner alive.
  return `${section.key}:${section.collapsed ? 'collapsed' : 'expanded'}:${generation}`
}

const EMPTY_ROW_KEYS: CombinedDiffSectionRowKeys = {
  allSectionsCollapsed: true,
  baselineReloads: [],
  rowKeys: [],
  structureRevision: 0
}

function scanCombinedDiffSectionRowKeys(
  previous: CombinedDiffSectionRowKeyCache | null,
  generation: number,
  sections: readonly DiffSection[]
): CombinedDiffSectionRowKeyCache {
  if (previous !== null && previous.sections === sections && previous.generation === generation) {
    return previous
  }
  if (sections.length === 0) {
    const value = previous?.value.rowKeys.length === 0 ? previous.value : EMPTY_ROW_KEYS
    return { collapsedCount: 0, generation, sections, value }
  }

  // Loads replace one section, so sibling identity proves their row keys are unchanged without allocation.
  const patchable =
    previous !== null &&
    previous.generation === generation &&
    previous.value.rowKeys.length === sections.length
  const previousCache = patchable ? previous! : null
  let rowKeys: string[] | undefined
  let baselineReloads: number[] | undefined
  let collapsedCount = previousCache?.collapsedCount ?? 0
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]!
    if (previousCache !== null && previousCache.sections[index] === section) {
      continue
    }
    // Only a transition into clean + stale needs a reload. Typing again re-arms it.
    if (section.baselineStale && !hasUnsavedEdit(section)) {
      const prior = previous?.sections[index]
      if (prior?.key !== section.key || !prior.baselineStale || hasUnsavedEdit(prior)) {
        baselineReloads ??= []
        baselineReloads.push(index)
      }
    }
    if (previousCache?.sections[index]?.collapsed === true) {
      collapsedCount -= 1
    }
    if (section.collapsed) {
      collapsedCount += 1
    }
    if (!previousCache) {
      continue
    }
    const rowKey = buildCombinedDiffSectionRowKey(section, generation)
    if (
      rowKey !== previousCache.value.rowKeys[index] ||
      section.contentGeneration !== previousCache.sections[index]?.contentGeneration
    ) {
      // Content-only loads usually leave every key intact.
      rowKeys ??= previousCache.value.rowKeys.slice()
      rowKeys[index] = rowKey
    }
  }

  if (!previousCache) {
    rowKeys = sections.map((section) => buildCombinedDiffSectionRowKey(section, generation))
  } else if (!rowKeys) {
    const value = previousCache.value
    if (!baselineReloads && !value.baselineReloads.length) {
      return { collapsedCount, generation, sections, value }
    }
    return {
      collapsedCount,
      generation,
      sections,
      value: { ...value, baselineReloads: baselineReloads ?? [] }
    }
  }
  return {
    collapsedCount,
    generation,
    sections,
    value: {
      baselineReloads: baselineReloads ?? EMPTY_ROW_KEYS.baselineReloads,
      allSectionsCollapsed: collapsedCount === sections.length,
      rowKeys,
      structureRevision: (previous?.value.structureRevision ?? 0) + 1
    }
  }
}

/** Share incremental row-key derivation across consumers; untouched rows need only pointer comparisons, avoiding quadratic scans and transient strings. */
export function useCombinedDiffSectionRowKeys({
  generation,
  sections
}: {
  generation: number
  sections: readonly DiffSection[]
}): CombinedDiffSectionRowKeys {
  const cacheRef = useRef<CombinedDiffSectionRowKeyCache | null>(null)
  const cache = useMemo(
    () => scanCombinedDiffSectionRowKeys(cacheRef.current, generation, sections),
    [generation, sections]
  )

  // Cache only committed sections; abandoned renders must not seed later patches. Layout timing supports same-commit rerenders.
  useLayoutEffect(() => {
    cacheRef.current = cache
  }, [cache])

  return cache.value
}
