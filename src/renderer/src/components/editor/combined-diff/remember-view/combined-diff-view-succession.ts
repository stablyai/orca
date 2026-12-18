import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import type { CombinedDiffViewMemory } from './combined-diff-view-cache'

/** The diff a tab-scoped key shows and the tab it belongs to. */
export type CombinedDiffViewSuccessionTag = {
  contentKey: string
  scopeId: string
}

/** Lets a fresh tab inherit the view its closed predecessor left for the same diff. */
export type CombinedDiffViewSuccession = CombinedDiffViewSuccessionTag & {
  isScopeOpen: (scopeId: string) => boolean
}

// Inactive open tabs unmount too. Only a closed tab of this exact diff can pass on its drafts.
export function inheritClosedDiffView(
  views: Map<string, CombinedDiffViewMemory>,
  worktreeId: string,
  succession: CombinedDiffViewSuccession,
  isMounted: (viewKey: string) => boolean,
  mode: 'preview' | 'claim'
): CombinedDiffViewMemory | undefined {
  const closed: [string, CombinedDiffViewMemory][] = []
  for (const [key, memory] of views) {
    if (
      memory.worktreeId === worktreeId &&
      memory.succession?.contentKey === succession.contentKey &&
      !succession.isScopeOpen(memory.succession.scopeId) &&
      !isMounted(key)
    ) {
      closed.push([key, memory])
    }
  }
  // A clean split can close last. Prefer the newest unsaved view, then the newest clean one.
  const latest = closed.at(-1)
  const draft =
    closed.length > 1
      ? closed.findLast(([, memory]) => memory.view?.sections.some(hasUnsavedEdit))
      : undefined
  const source = draft ?? latest
  if (mode === 'preview' || !source) {
    return source?.[1]
  }
  views.delete(source[0])
  if (closed.length === 1) {
    return source[1]
  }

  const inherited = new Map(
    draft?.[1].view?.sections.filter(hasUnsavedEdit).map((section) => [section.key, section])
  )
  for (const [key, memory] of closed) {
    if (key === source[0]) {
      continue
    }
    // A duplicate must not resurface after the inherited copy is saved.
    const view = memory.view
    const sections = view?.sections.filter((section) => {
      const copy = inherited.get(section.key)
      return (
        hasUnsavedEdit(section) &&
        (!copy ||
          copy.modifiedContent !== section.modifiedContent ||
          copy.saveConflict !== section.saveConflict)
      )
    })
    if (view && sections?.length) {
      views.set(key, { ...memory, view: { ...view, sections, requiresReload: true } })
    } else {
      views.delete(key)
    }
  }
  return source[1]
}
