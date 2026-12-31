import type { DiffSection } from '../../diff/sections/diff-section-types'
import { hasUnsavedEdit } from './combined-diff-section-load-state'

// Bound retained clean bodies across a mounted combined diff (2x the inactive cache ceiling).
const MAX_MOUNTED_COMBINED_DIFF_BODY_CHARACTERS = 12_000_000
const MOUNTED_BODY_PROTECTED_MARGIN = 6

// Dirty edits and save conflicts must survive eviction; loading and on-demand sections hold no body.
export function isReloadableCombinedDiffSection(section: DiffSection): boolean {
  return !hasUnsavedEdit(section) && !section.loading && section.loadOnDemand !== true
}

export function reloadableCombinedDiffBodyCharacters(section: DiffSection): number {
  if (!isReloadableCombinedDiffSection(section)) {
    return 0
  }
  const result = section.diffResult
  // Text results mirror the section strings; binary/image bodies live only in the result.
  return (
    section.originalContent.length +
    section.modifiedContent.length +
    (result && result.originalContent !== section.originalContent
      ? result.originalContent.length
      : 0) +
    (result && result.modifiedContent !== section.modifiedContent
      ? result.modifiedContent.length
      : 0)
  )
}

export function clearEvictedCombinedDiffSectionBody(section: DiffSection): DiffSection {
  return {
    ...section,
    originalContent: '',
    modifiedContent: '',
    loading: true,
    error: undefined,
    diffResult: null,
    largeDiffRenderLimit: null,
    contentGeneration: (section.contentGeneration ?? 0) + 1
  }
}

function protectedIndexWindow(
  protectedIndices: ReadonlySet<number>,
  anchorIndex: number
): { min: number; max: number; center: number } {
  let min = Infinity
  let max = -Infinity
  for (const index of protectedIndices) {
    if (index < min) {
      min = index
    }
    if (index > max) {
      max = index
    }
  }
  if (!Number.isFinite(min)) {
    min = anchorIndex
    max = anchorIndex
  }
  return {
    min: min - MOUNTED_BODY_PROTECTED_MARGIN,
    max: max + MOUNTED_BODY_PROTECTED_MARGIN,
    center: (min + max) / 2
  }
}

/** Evicts farthest-from-viewport clean offscreen section bodies when a mounted diff exceeds budget. */
export function trimMountedOffscreenDiffBodies(
  sections: DiffSection[],
  {
    protectedIndices,
    anchorIndex,
    maxCharacters = MAX_MOUNTED_COMBINED_DIFF_BODY_CHARACTERS
  }: {
    protectedIndices: ReadonlySet<number>
    anchorIndex: number
    maxCharacters?: number
  }
): DiffSection[] {
  let totalCharacters = 0
  for (const section of sections) {
    totalCharacters += reloadableCombinedDiffBodyCharacters(section)
  }
  if (totalCharacters <= maxCharacters) {
    return sections
  }
  const window = protectedIndexWindow(protectedIndices, anchorIndex)
  const candidates: { index: number; chars: number; distance: number }[] = []
  for (let i = 0; i < sections.length; i += 1) {
    if (i === anchorIndex || protectedIndices.has(i) || (i >= window.min && i <= window.max)) {
      continue
    }
    const chars = reloadableCombinedDiffBodyCharacters(sections[i])
    if (chars > 0) {
      candidates.push({ index: i, chars, distance: Math.abs(i - window.center) })
    }
  }
  if (candidates.length === 0) {
    return sections
  }
  candidates.sort((a, b) => b.distance - a.distance)
  const evicted = new Set<number>()
  for (const candidate of candidates) {
    if (totalCharacters <= maxCharacters) {
      break
    }
    evicted.add(candidate.index)
    totalCharacters -= candidate.chars
  }
  if (evicted.size === 0) {
    return sections
  }
  return sections.map((section, index) =>
    evicted.has(index) ? clearEvictedCombinedDiffSectionBody(section) : section
  )
}
