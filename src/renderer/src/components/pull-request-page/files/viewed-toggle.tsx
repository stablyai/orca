import React, { useCallback, useRef } from 'react'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'

const REFOCUS_FRAMES = 10

/** Watches for a deliberate focus or pointer move elsewhere while a viewed write is in flight. */
function trackFocusOwnership(path: string): { moved: () => boolean; stop: () => void } {
  let moved = false
  const onMove = (event: Event): void => {
    // Why: the checkbox remounts on fold, so "ours" means any checkbox for the same file.
    const own = event.target instanceof Element && event.target.closest('[data-viewed-path]')
    if (!(own instanceof HTMLElement) || own.dataset.viewedPath !== path) {
      moved = true
    }
  }
  document.addEventListener('focusin', onMove, true)
  document.addEventListener('pointerdown', onMove, true)
  return {
    moved: () => moved,
    stop: () => {
      document.removeEventListener('focusin', onMove, true)
      document.removeEventListener('pointerdown', onMove, true)
    }
  }
}

/** Returns focus to a viewed checkbox that lost it to its own disable/remount, never over a later user choice. */
function restoreViewedCheckboxFocus(
  container: HTMLElement | null,
  path: string,
  owner: ReturnType<typeof trackFocusOwnership>,
  frame = 0
): void {
  window.requestAnimationFrame(() => {
    const active = document.activeElement
    if (owner.moved() || (active && active !== document.body && !container?.contains(active))) {
      owner.stop()
      return
    }
    const target = [
      ...(container?.querySelectorAll<HTMLButtonElement>('[data-viewed-path]') ?? [])
    ].find((element) => element.dataset.viewedPath === path)
    if (target && !target.disabled && active !== target) {
      target.focus()
    }
    // Why: the row re-enables and remounts over the next few frames, which can drop focus again.
    if (frame < REFOCUS_FRAMES) {
      restoreViewedCheckboxFocus(container, path, owner, frame + 1)
      return
    }
    owner.stop()
  })
}

/**
 * Renders each section's Viewed checkbox. A landed viewed write folds the file and unviewed reopens it,
 * but only when no fold changed and the diff was not rebuilt while the write was in flight.
 */
export function usePRViewedFold({
  fileByPath,
  pendingViewedPaths,
  onViewedChange,
  sectionsRef,
  generationRef,
  toggleSection,
  setAllSectionsCollapsed,
  scrollContainerRef
}: {
  fileByPath: ReadonlyMap<string, GitHubPRFile>
  pendingViewedPaths: ReadonlySet<string>
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
  sectionsRef: React.RefObject<DiffSection[]>
  generationRef: React.RefObject<number>
  toggleSection: (index: number) => void
  setAllSectionsCollapsed: (collapsed: boolean) => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
}): {
  renderViewedCheckbox: (section: DiffSection, index: number) => React.ReactNode
  toggleSection: (index: number) => void
  setAllSectionsCollapsed: (collapsed: boolean) => void
} {
  // Why: bumped by every fold the user makes, so a late viewed write cannot override a newer choice.
  const foldRevisionRef = useRef(0)
  const trackedToggleSection = useCallback(
    (index: number) => {
      foldRevisionRef.current += 1
      toggleSection(index)
    },
    [toggleSection]
  )
  const trackedSetAllSectionsCollapsed = useCallback(
    (collapsed: boolean) => {
      foldRevisionRef.current += 1
      setAllSectionsCollapsed(collapsed)
    },
    [setAllSectionsCollapsed]
  )

  const renderViewedCheckbox = useCallback(
    (section: DiffSection) => {
      const file = fileByPath.get(section.path)
      if (!file) {
        return null
      }
      const viewed = isPRFileViewed(file)
      const pending = pendingViewedPaths.has(file.path)
      return (
        <PRViewedCheckbox
          checked={viewed}
          pending={pending}
          filePath={file.path}
          onToggle={() => {
            if (pending) {
              return
            }
            const nextViewed = !viewed
            const generation = generationRef.current
            const foldRevision = foldRevisionRef.current
            const active = document.activeElement
            const hadFocus =
              active instanceof HTMLElement && active.dataset.viewedPath === file.path
            const owner = hadFocus ? trackFocusOwnership(file.path) : null
            const settle = (landed: boolean): void => {
              const index = sectionsRef.current.findIndex((s) => s.key === section.key)
              const current = sectionsRef.current[index]
              const stillOwned =
                generationRef.current === generation && foldRevisionRef.current === foldRevision
              if (landed && stillOwned && current && current.collapsed !== nextViewed) {
                toggleSection(index)
              }
              if (owner) {
                restoreViewedCheckboxFocus(scrollContainerRef.current, file.path, owner)
              }
            }
            void onViewedChange(file.path, nextViewed).then(settle, () => settle(false))
          }}
        />
      )
    },
    [
      fileByPath,
      generationRef,
      onViewedChange,
      pendingViewedPaths,
      scrollContainerRef,
      sectionsRef,
      toggleSection
    ]
  )

  return {
    renderViewedCheckbox,
    toggleSection: trackedToggleSection,
    setAllSectionsCollapsed: trackedSetAllSectionsCollapsed
  }
}
