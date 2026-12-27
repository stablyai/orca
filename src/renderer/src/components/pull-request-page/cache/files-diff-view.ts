import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'

export type CachedPRFilesDiffViewState = {
  entrySignature: string
  sections: DiffSection[]
  sectionHeights: Record<number, number>
  loadedIndices: number[]
  scrollTop: number
  sideBySide: boolean
  fileTreeCollapsed: boolean
  activeTreeSectionKey: string | null
}

const MAX_CACHED_PR_FILES_DIFF_VIEWS = 12
const MAX_PR_FILES_DIFF_BODY_CHARACTERS = 16_000_000

const bodyCharactersBySections = new WeakMap<DiffSection[], number>()

export const prFilesDiffViewStateCache = new Map<string, CachedPRFilesDiffViewState>()
export const prFilesDiffScrollTopCache = new Map<string, number>()

function sectionBodyCharacters(sections: DiffSection[]): number {
  const cached = bodyCharactersBySections.get(sections)
  if (cached !== undefined) {
    return cached
  }
  let total = 0
  for (const section of sections) {
    const diffOriginal =
      section.diffResult && 'originalContent' in section.diffResult
        ? section.diffResult.originalContent.length
        : 0
    const diffModified =
      section.diffResult && 'modifiedContent' in section.diffResult
        ? section.diffResult.modifiedContent.length
        : 0
    total +=
      Math.max(section.originalContent.length, diffOriginal) +
      Math.max(section.modifiedContent.length, diffModified)
  }
  bodyCharactersBySections.set(sections, total)
  return total
}

/** Stores PR diff view state with LRU count and character-budget eviction while always keeping the active entry. */
export function setPRFilesDiffViewState(key: string, value: CachedPRFilesDiffViewState): void {
  prFilesDiffViewStateCache.delete(key)
  prFilesDiffViewStateCache.set(key, value)

  while (prFilesDiffViewStateCache.size > MAX_CACHED_PR_FILES_DIFF_VIEWS) {
    const oldestKey = prFilesDiffViewStateCache.keys().next().value
    if (oldestKey === undefined || oldestKey === key) {
      break
    }
    prFilesDiffViewStateCache.delete(oldestKey)
  }

  let totalCharacters = 0
  for (const entry of prFilesDiffViewStateCache.values()) {
    totalCharacters += sectionBodyCharacters(entry.sections)
  }
  if (totalCharacters <= MAX_PR_FILES_DIFF_BODY_CHARACTERS) {
    return
  }

  for (const [candidateKey, entry] of prFilesDiffViewStateCache) {
    if (totalCharacters <= MAX_PR_FILES_DIFF_BODY_CHARACTERS || candidateKey === key) {
      break
    }
    totalCharacters -= sectionBodyCharacters(entry.sections)
    prFilesDiffViewStateCache.delete(candidateKey)
  }
}
