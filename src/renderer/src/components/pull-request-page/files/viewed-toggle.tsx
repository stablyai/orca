import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'

/**
 * Renders each section's Viewed checkbox. A landed viewed write folds its file and unviewed reopens it,
 * unless the user changed that file's fold (or folded all) or the diff was rebuilt while it was in flight.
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
  // Why: per-file fold revisions plus one for fold-all, so only a change to the same file cancels its viewed fold.
  const sectionRevisionsRef = useRef(new Map<string, number>())
  const allRevisionRef = useRef(0)
  const focusPathRef = useRef<string | null>(null)
  // Why: the file whose focused checkbox started a write; any deliberate move elsewhere releases it.
  const focusOwnerRef = useRef<string | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)

  useEffect(() => {
    const release = (event: Event): void => {
      const own =
        event.target instanceof Element ? event.target.closest('[data-viewed-path]') : null
      if (!(own instanceof HTMLElement) || own.dataset.viewedPath !== focusOwnerRef.current) {
        focusOwnerRef.current = null
      }
    }
    document.addEventListener('pointerdown', release, true)
    document.addEventListener('focusin', release, true)
    return () => {
      document.removeEventListener('pointerdown', release, true)
      document.removeEventListener('focusin', release, true)
    }
  }, [])

  const trackedToggleSection = useCallback(
    (index: number) => {
      const key = sectionsRef.current[index]?.key
      if (key) {
        const revisions = sectionRevisionsRef.current
        revisions.set(key, (revisions.get(key) ?? 0) + 1)
      }
      toggleSection(index)
    },
    [sectionsRef, toggleSection]
  )
  const trackedSetAllSectionsCollapsed = useCallback(
    (collapsed: boolean) => {
      allRevisionRef.current += 1
      setAllSectionsCollapsed(collapsed)
    },
    [setAllSectionsCollapsed]
  )

  // Why: a fold remounts the row and disabling it while pending can drop focus; return it once, after the commit.
  useLayoutEffect(() => {
    const path = focusPathRef.current
    focusPathRef.current = null
    const active = document.activeElement
    if (!path || (active && active !== document.body)) {
      return
    }
    const target = [
      ...(scrollContainerRef.current?.querySelectorAll<HTMLElement>('[data-viewed-path]') ?? [])
    ].find((element) => element.dataset.viewedPath === path)
    target?.focus()
  }, [focusRequest, scrollContainerRef])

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
          changedSinceViewed={file.viewerViewedState === 'DISMISSED'}
          checked={viewed}
          pending={pending}
          filePath={file.path}
          onToggle={() => {
            if (pending) {
              return
            }
            const nextViewed = !viewed
            const generation = generationRef.current
            const allRevision = allRevisionRef.current
            const sectionRevision = sectionRevisionsRef.current.get(section.key) ?? 0
            const active = document.activeElement
            const hadFocus =
              active instanceof HTMLElement && active.dataset.viewedPath === file.path
            focusOwnerRef.current = hadFocus ? file.path : null
            const settle = (landed: boolean): void => {
              const index = sectionsRef.current.findIndex((s) => s.key === section.key)
              const current = sectionsRef.current[index]
              const unchanged =
                generationRef.current === generation &&
                allRevisionRef.current === allRevision &&
                (sectionRevisionsRef.current.get(section.key) ?? 0) === sectionRevision
              if (landed && unchanged && current && current.collapsed !== nextViewed) {
                toggleSection(index)
              }
              if (focusOwnerRef.current === file.path) {
                focusOwnerRef.current = null
                focusPathRef.current = file.path
                setFocusRequest((request) => request + 1)
              }
            }
            void onViewedChange(file.path, nextViewed).then(settle, () => settle(false))
          }}
        />
      )
    },
    [fileByPath, generationRef, onViewedChange, pendingViewedPaths, sectionsRef, toggleSection]
  )

  return {
    renderViewedCheckbox,
    toggleSection: trackedToggleSection,
    setAllSectionsCollapsed: trackedSetAllSectionsCollapsed
  }
}
