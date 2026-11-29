import React, { useCallback } from 'react'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'

function refocusViewedCheckbox(container: HTMLElement | null, path: string): void {
  // Why: folding remounts the row, so keyboard focus would otherwise fall back to the page.
  window.requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) {
      return
    }
    const target = [...(container?.querySelectorAll<HTMLElement>('[data-viewed-path]') ?? [])].find(
      (element) => element.dataset.viewedPath === path
    )
    target?.focus()
  })
}

/** Renders each section's Viewed checkbox; a landed viewed write folds the file, unviewed reopens it. */
export function usePRViewedToggleRenderer({
  fileByPath,
  pendingViewedPaths,
  onViewedChange,
  sectionsRef,
  toggleSection,
  scrollContainerRef
}: {
  fileByPath: ReadonlyMap<string, GitHubPRFile>
  pendingViewedPaths: ReadonlySet<string>
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
  sectionsRef: React.RefObject<DiffSection[]>
  toggleSection: (index: number) => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
}): (section: DiffSection, index: number) => React.ReactNode {
  return useCallback(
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
            const collapsedAtClick = section.collapsed
            void onViewedChange(file.path, nextViewed)
              .then((landed) => {
                const index = sectionsRef.current.findIndex((s) => s.key === section.key)
                const current = sectionsRef.current[index]
                // Why: fold only once the write lands, and never over a fold the user changed meanwhile.
                if (
                  !landed ||
                  !current ||
                  current.collapsed !== collapsedAtClick ||
                  current.collapsed === nextViewed
                ) {
                  return
                }
                toggleSection(index)
                refocusViewedCheckbox(scrollContainerRef.current, file.path)
              })
              .catch(() => {})
          }}
        />
      )
    },
    [fileByPath, onViewedChange, pendingViewedPaths, scrollContainerRef, sectionsRef, toggleSection]
  )
}
