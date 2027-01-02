import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { EditorPathMutationTarget, SavedFileText } from '@/lib/editor/autosave/editor-autosave'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  hasUnsavedEdit,
  withTextSavedElsewhere
} from '../load-sections/combined-diff-section-load-state'
import {
  inheritClosedDiffView,
  type CombinedDiffViewSuccession,
  type CombinedDiffViewSuccessionTag
} from './combined-diff-view-succession'

export type { CombinedDiffViewSuccession }

export type CachedCombinedDiffViewState = {
  entrySignature: string
  gitStatusSignature: string
  sections: DiffSection[]
  sectionHeights: Record<number, number>
  loadedIndices: number[]
  /** The list the tab was opened with; its rows are continued only for that same list. */
  listSnapshot?: readonly GitStatusEntry[]
  /** Holds only the unsaved sections of a closed duplicate view; a mount builds the other rows from disk. */
  requiresReload?: true
}

export type CombinedDiffViewMemory = {
  worktreeId: string
  succession?: CombinedDiffViewSuccessionTag
  view?: CachedCombinedDiffViewState
  scrollTop?: number
  scrollAnchor?: NonNullable<VirtualizedScrollAnchor>
}

/** A mounted viewer's write access to its key; revoked only when its workspace is forgotten. */
export type CombinedDiffViewLease = {
  readonly viewKey: string
  readonly succession?: CombinedDiffViewSuccessionTag
  worktreeId: string
  revoked: boolean
  /** The sections on screen; they write over this memory with every change. */
  setSections?: (update: (sections: DiffSection[]) => DiffSection[]) => void
}

// Drafts and mounted views are pinned, so the cache may exceed this while they are held.
const MAX_CACHED_COMBINED_DIFF_VIEWS = 10
const MAX_INACTIVE_COMBINED_DIFF_BODY_CHARACTERS = 6_000_000

const bodyCharactersBySections = new WeakMap<DiffSection[], number>()
const memoryByViewKey = new Map<string, CombinedDiffViewMemory>()
const mountedLeases = new Set<CombinedDiffViewLease>()

/** Sections holding text no session save carries, closed tabs' included. */
export function unsavedCombinedDiffSections(): {
  worktreeId: string
  tabId: string | undefined
  section: DiffSection
}[] {
  return [...memoryByViewKey.values()].flatMap(({ worktreeId, succession, view }) =>
    (view?.sections ?? [])
      .filter(hasUnsavedEdit)
      .map((section) => ({ worktreeId, tabId: succession?.scopeId, section }))
  )
}

/** Replaces one file's section in the View all of a tab, on screen or not. False when `replace` found nothing to do. */
export function replaceCombinedDiffSection(
  tabId: string,
  sectionKey: string,
  replace: (section: DiffSection) => DiffSection | undefined
): boolean {
  let replaced = false
  const replaceIn = (sections: DiffSection[]): DiffSection[] =>
    sections.map((section) => {
      const next = section.key === sectionKey ? replace(section) : undefined
      replaced ||= next !== undefined
      return next ? { ...next, contentGeneration: (section.contentGeneration ?? 0) + 1 } : section
    })
  for (const [viewKey, memory] of memoryByViewKey) {
    if (memory.view && memory.succession?.scopeId === tabId) {
      const view = { ...memory.view, sections: replaceIn(memory.view.sections) }
      memoryByViewKey.set(viewKey, { ...memory, view })
    }
  }
  for (const lease of mountedLeases) {
    if (lease.succession?.scopeId === tabId) {
      lease.setSections?.(replaceIn)
    }
  }
  return replaced
}

function isMountedViewKey(viewKey: string): boolean {
  for (const lease of mountedLeases) {
    if (lease.viewKey === viewKey) {
      return true
    }
  }
  return false
}

// Unsaved section edits live only here once their tab unmounts, so evicting them loses user work.
function canEvictCombinedDiffView(viewKey: string, memory: CombinedDiffViewMemory): boolean {
  if (memory.view?.sections.some(hasUnsavedEdit)) {
    return false
  }
  return !isMountedViewKey(viewKey)
}

function evictOldestReloadableViews(): void {
  for (const [viewKey, memory] of memoryByViewKey) {
    if (memoryByViewKey.size <= MAX_CACHED_COMBINED_DIFF_VIEWS) {
      return
    }
    if (canEvictCombinedDiffView(viewKey, memory)) {
      memoryByViewKey.delete(viewKey)
    }
  }
}

function writeViewMemory(viewKey: string, memory: CombinedDiffViewMemory): void {
  memoryByViewKey.delete(viewKey)
  memoryByViewKey.set(viewKey, memory)
  evictOldestReloadableViews()
}

/** Without `inherit` this reads only `viewKey`; with it, a key that has no view yet previews what it would inherit. */
export function readCombinedDiffViewMemory(
  viewKey: string,
  inherit?: { worktreeId: string; succession: CombinedDiffViewSuccession }
): Readonly<CombinedDiffViewMemory> | undefined {
  const own = memoryByViewKey.get(viewKey)
  if (own || !inherit) {
    return own
  }
  return inheritClosedDiffView(
    memoryByViewKey,
    inherit.worktreeId,
    inherit.succession,
    isMountedViewKey,
    'preview'
  )
}

export function claimCombinedDiffView(
  viewKey: string,
  worktreeId: string,
  succession?: CombinedDiffViewSuccession,
  mayHaveChanged: (section: DiffSection) => boolean = () => true
): CombinedDiffViewLease {
  if (memoryByViewKey.get(viewKey)?.worktreeId !== worktreeId) {
    memoryByViewKey.delete(viewKey)
  }
  const tag = succession ? { contentKey: succession.contentKey, scopeId: succession.scopeId } : null
  const lease: CombinedDiffViewLease = {
    viewKey,
    ...(tag ? { succession: tag } : {}),
    worktreeId,
    revoked: false
  }
  mountedLeases.add(lease)
  if (succession && tag && !memoryByViewKey.has(viewKey)) {
    const source = inheritClosedDiffView(
      memoryByViewKey,
      worktreeId,
      succession,
      isMountedViewKey,
      'claim'
    )
    if (source) {
      // A closed tab hears of no file changes, but a committed file must keep its review.
      const { view } = source
      const stale = new Set(view?.sections.filter(mayHaveChanged))
      const inherited = view && {
        ...view,
        sections: view.sections.map<DiffSection>((section) =>
          stale.has(section)
            ? {
                ...section,
                ...(hasUnsavedEdit(section) ? { baselineStale: true } : {}),
                ...(section.diffResult ? { unreadSinceReopen: true } : {})
              }
            : section
        ),
        loadedIndices: view.loadedIndices.filter((index) => !stale.has(view.sections[index]))
      }
      writeViewMemory(viewKey, { ...source, view: inherited, succession: tag })
    }
  }
  return lease
}

// The unmount snapshot still needs this lease to write after mount tracking releases.
export function releaseCombinedDiffView(lease: CombinedDiffViewLease): void {
  mountedLeases.delete(lease)
  evictOldestReloadableViews()
  trimInactiveDiffBodies()
}

export function rememberCombinedDiffView(
  lease: CombinedDiffViewLease | null,
  patch: Partial<Omit<CombinedDiffViewMemory, 'worktreeId'>>
): void {
  if (!lease || lease.revoked) {
    return
  }
  const memory = memoryByViewKey.get(lease.viewKey)
  const owned = memory?.worktreeId === lease.worktreeId ? memory : { worktreeId: lease.worktreeId }
  writeViewMemory(lease.viewKey, {
    ...owned,
    ...patch,
    ...(lease.succession ? { succession: lease.succession } : {})
  })
  trimInactiveDiffBodies()
}

/** A remount reads only this row again; the other rows may be the last copy of a committed review. */
export function markCombinedDiffSectionUnread(
  lease: CombinedDiffViewLease | null,
  index: number
): void {
  const memory = lease ? memoryByViewKey.get(lease.viewKey) : undefined
  const view = memory && memory.worktreeId === lease?.worktreeId ? memory.view : undefined
  if (view?.loadedIndices.includes(index)) {
    rememberCombinedDiffView(lease, {
      view: { ...view, loadedIndices: view.loadedIndices.filter((loaded) => loaded !== index) }
    })
  }
}

// Dirty edits and save conflicts must survive invalidation; loading and on-demand sections hold no body to release.
function isReloadableSection(section: DiffSection): boolean {
  return !hasUnsavedEdit(section) && !section.loading && section.loadOnDemand !== true
}

function reloadableBodyCharacters(section: DiffSection): number {
  if (!isReloadableSection(section)) {
    return 0
  }
  const result = section.diffResult
  // Text results mirror the section strings; binary bodies live only in the result.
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

function cachedBodyCharacters(view: CachedCombinedDiffViewState): number {
  let characters = bodyCharactersBySections.get(view.sections)
  if (characters === undefined) {
    characters = view.sections.reduce(
      (total, section) => total + reloadableBodyCharacters(section),
      0
    )
    bodyCharactersBySections.set(view.sections, characters)
  }
  return characters
}

function trimInactiveDiffBodies(): void {
  let retainedCharacters = 0
  for (const [viewKey, memory] of memoryByViewKey) {
    const view = isMountedViewKey(viewKey) ? undefined : memory.view
    if (view) {
      retainedCharacters += cachedBodyCharacters(view)
    }
  }
  for (const [viewKey, memory] of memoryByViewKey) {
    if (retainedCharacters <= MAX_INACTIVE_COMBINED_DIFF_BODY_CHARACTERS) {
      break
    }
    if (!memory.view || isMountedViewKey(viewKey)) {
      continue
    }
    const characters = cachedBodyCharacters(memory.view)
    if (characters === 0) {
      continue
    }
    const view = invalidateCleanSections(
      memory.view,
      (section) => reloadableBodyCharacters(section) > 0
    )
    memoryByViewKey.set(viewKey, { ...memory, view })
    retainedCharacters -= characters
  }
}

// Dirty cached edits survive until their guarded save or conflict action handles disk changes.
function invalidateCleanSections(
  view: CachedCombinedDiffViewState,
  isStale: (section: DiffSection) => boolean,
  saved?: SavedFileText
): CachedCombinedDiffViewState {
  let changed = false
  const sections = view.sections.map((section) => {
    if (!isReloadableSection(section) || !isStale(section)) {
      return section
    }
    const updated = saved ? withTextSavedElsewhere(section, saved) : null
    changed ||= updated !== section
    if (updated) {
      return updated
    }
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
  })
  if (!changed) {
    return view
  }
  return {
    ...view,
    sections,
    loadedIndices: view.loadedIndices.filter((index) => !sections[index]?.loading)
  }
}

function invalidateCachedViews(
  matches: (memory: CombinedDiffViewMemory) => boolean,
  isStale: (section: DiffSection) => boolean,
  saved?: SavedFileText
): void {
  for (const [viewKey, memory] of memoryByViewKey) {
    if (!memory.view || !matches(memory)) {
      continue
    }
    const view = invalidateCleanSections(memory.view, isStale, saved)
    if (view !== memory.view) {
      memoryByViewKey.set(viewKey, { ...memory, view })
    }
  }
}

export function forgetCombinedDiffViewsShowingPath({
  relativePath,
  saved,
  worktreeId
}: EditorPathMutationTarget): void {
  invalidateCachedViews(
    (memory) => !saved || memory.worktreeId === worktreeId,
    (section) => section.path === relativePath,
    saved
  )
}

/** An overflow names no paths, so every clean cached section of the workspace may be stale. */
export function forgetCombinedDiffViewBodiesForWorktree(worktreeId: string): void {
  invalidateCachedViews(
    (memory) => memory.worktreeId === worktreeId,
    () => true
  )
}

export function renameCombinedDiffViewOwner(oldWorktreeId: string, newWorktreeId: string): void {
  for (const [viewKey, memory] of memoryByViewKey) {
    if (memory.worktreeId === oldWorktreeId) {
      memoryByViewKey.set(viewKey, { ...memory, worktreeId: newWorktreeId })
    }
  }
  for (const lease of mountedLeases) {
    if (lease.worktreeId === oldWorktreeId) {
      lease.worktreeId = newWorktreeId
    }
  }
}

/** A deleted workspace cannot restore its cached file bodies. Ordinary tab closes keep them. */
export function forgetCombinedDiffViewsForWorktrees(worktreeIds: Iterable<string>): void {
  const removed = new Set(worktreeIds)
  for (const [viewKey, memory] of memoryByViewKey) {
    if (removed.has(memory.worktreeId)) {
      memoryByViewKey.delete(viewKey)
    }
  }
  for (const lease of mountedLeases) {
    if (removed.has(lease.worktreeId)) {
      lease.revoked = true
      mountedLeases.delete(lease)
    }
  }
}

export function clearCombinedDiffViewMemory(): void {
  memoryByViewKey.clear()
  mountedLeases.clear()
}
